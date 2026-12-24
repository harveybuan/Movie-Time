import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as nodeCrypto from 'node:crypto';
import test from 'node:test';
import ts from 'typescript';

import { ensureIndexes, INDEXES } from '../lib/db/couchbase-indexes.mjs';

function load(path, stubs = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const runtimeModule = { exports: {} };
  new Function('require', 'exports', 'module', output)((name) => {
    if (!(name in stubs)) throw new Error(`Unexpected import: ${name}`);
    return stubs[name];
  }, runtimeModule.exports, runtimeModule);
  return runtimeModule.exports;
}

const nextServer = { NextResponse: { json: (body, init) => Response.json(body, init) } };
const env = load('lib/env.ts');
const withApiErrors = load('lib/api/with-api-errors.ts', { 'next/server': nextServer });
const events = load('lib/realtime/library-events.ts');
const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

function setEnv(t, values) {
  const previous = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

function cronRoute({ failing = false, indexError = false } = {}) {
  const operations = [];
  const connection = {
    bucket: { name: 'fixture' },
    cluster: { query: async () => { operations.push('query'); return { rows: [1] }; } },
    scope: { name: '_default', collection: (name) => ({
      upsert: async () => { operations.push(`write ${name}`); if (failing) throw new Error('offline'); },
      get: async () => { operations.push(`read ${name}`); },
    }) },
  };
  const route = load('app/api/cron/database/route.ts', {
    'next/server': nextServer,
    '@/lib/cron-auth': load('lib/cron-auth.ts', { 'node:crypto': nodeCrypto, '@/lib/env': env }),
    '@/lib/api/with-api-errors': withApiErrors,
    '@/lib/db/couchbase': { getCouchbase: async () => connection },
    '@/lib/db/couchbase-indexes.mjs': { ensureIndexes: async () => { if (indexError) throw new Error('denied'); return { online: 1 }; } },
  });
  return { operations, route };
}

const cronRequest = (authorization) => new Request('http://localhost/api/cron/database', authorization ? { headers: { authorization } } : {});

test('the keep-awake job runs daily against the route that serves it', () => {
  const schedule = vercel.schedules['database-keep-awake'];
  assert.match(schedule.schedule, /^\d+ \d+ \* \* \*$/);
  assert.equal(schedule.requestMethod, 'GET');
  assert.ok(readFileSync(new URL(`../app${schedule.path}/route.ts`, import.meta.url), 'utf8').includes('export const GET'));
});

test('the keep-awake job rejects callers without the secret, and everyone when no secret is set', async (t) => {
  setEnv(t, { CRON_SECRET: '' });
  const { operations, route } = cronRoute();
  assert.equal((await route.GET(cronRequest('Bearer '))).status, 401);
  process.env.CRON_SECRET = 'fixture-secret-value';
  assert.equal((await route.GET(cronRequest())).status, 401);
  assert.equal((await route.GET(cronRequest('Bearer wrong'))).status, 401);
  assert.deepEqual(operations, []);
});

test('the keep-awake job writes, reads and queries, and survives an index failure', async (t) => {
  setEnv(t, { CRON_SECRET: 'fixture-secret-value' });
  t.mock.method(console, 'log', () => {});
  const { operations, route } = cronRoute({ indexError: true });
  const response = await route.GET(cronRequest('Bearer fixture-secret-value'));
  assert.equal(response.status, 200);
  assert.deepEqual(operations, ['write identity', 'read identity', 'query']);
  assert.deepEqual((await response.json()).indexes, { failed: ['Error'] });
});

test('the keep-awake job reports failure when the database does not answer', async (t) => {
  setEnv(t, { CRON_SECRET: 'fixture-secret-value' });
  t.mock.method(console, 'error', () => {});
  const { route } = cronRoute({ failing: true });
  assert.ok((await route.GET(cronRequest('Bearer fixture-secret-value'))).status >= 500);
});

test('index names are unique and every media collection covers the library queries', () => {
  for (const [collection, indexes] of Object.entries(INDEXES)) {
    const names = indexes.map(([name]) => name);
    assert.equal(new Set(names).size, names.length, collection);
    for (const [, fields] of indexes) for (const field of fields) assert.match(field, /^\w+( DESC)?$/);
  }
  for (const collection of ['papiflix', 'papianime', 'mangadex']) {
    const fields = INDEXES[collection].map(([, columns]) => columns.join(','));
    assert.ok(fields.includes('type,userId,experience,watchedAt DESC'), collection);
    assert.ok(fields.includes('type,userId,experience,updatedAt DESC'), collection);
  }
});

test('only missing indexes are created, and unbuilt ones are built once per collection', async () => {
  const all = Object.entries(INDEXES).flatMap(([collection, indexes]) => indexes.map(([name]) => ({ keyspace_id: collection, name, state: 'online' })));
  const missing = all.find((row) => row.name === 'idx_papiflix_library_watched');
  const deferred = all.find((row) => row.name === 'idx_papiflix_library_updated');
  deferred.state = 'deferred';
  const statements = [];
  const report = await ensureIndexes({ query: async (statement) => {
    if (statement.startsWith('SELECT')) return { rows: all.filter((row) => row !== missing) };
    statements.push(statement);
    return { rows: [] };
  } }, 'movies', '_default');
  assert.deepEqual(statements, [
    'CREATE INDEX `idx_papiflix_library_watched` IF NOT EXISTS ON `movies`.`_default`.`papiflix`(`type`, `userId`, `experience`, `watchedAt` DESC) WITH {"defer_build": true}',
    'BUILD INDEX ON `movies`.`_default`.`papiflix`(`idx_papiflix_library_watched`, `idx_papiflix_library_updated`)',
  ]);
  assert.deepEqual(report.created, ['idx_papiflix_library_watched']);
  assert.deepEqual(report.failed, []);
  assert.equal(report.online, all.length - 2);
});

test('index setup can be limited to the collections a migration creates', async () => {
  const keyspaces = new Set();
  await ensureIndexes({ query: async (statement) => {
    if (!statement.startsWith('SELECT')) keyspaces.add(statement.match(/`_default`\.`(\w+)`/)[1]);
    return { rows: [] };
  } }, 'movies', '_default', ['identity', 'papiflix']);
  assert.deepEqual([...keyspaces], ['identity', 'papiflix']);
});

test('one refused index does not stop the others', async () => {
  const report = await ensureIndexes({ query: async (statement) => {
    if (statement.startsWith('SELECT')) return { rows: [] };
    if (statement.includes('idx_papiflix_library_watched') && statement.startsWith('CREATE')) throw new Error('refused');
    return { rows: [] };
  } }, 'movies', '_default');
  assert.deepEqual(report.failed, ['idx_papiflix_library_watched: Error']);
  assert.equal(report.created.length, Object.values(INDEXES).flat().length - 1);
});

function publisher({ fail = false } = {}) {
  const sent = [];
  const pending = [];
  const publish = load('lib/realtime/publish.ts', {
    'ably': { Rest: class { channels = { get: (name) => ({ publish: async (event, data) => { if (fail) throw new Error('down'); sent.push({ data, event, name }); } }) }; } },
    'next/server': { after: (task) => pending.push(task()) },
    '@/lib/env': env,
    './library-events': events,
  });
  return { publish: publish.publishLibraryEvent, sent, settle: () => Promise.all(pending) };
}
const watched = (extra = {}, completed = false) => ({ kind: 'watched', experience: 'papiflix', entry: { mediaId: '42', mediaProvider: 'tmdb', mediaType: 'movie', ...extra }, progress: { completed } });

test('playback saves are throttled per title, while finishing one is sent at once', async (t) => {
  setEnv(t, { ABLY_API_KEY: 'fixture:key' });
  const { publish, sent, settle } = publisher();
  publish('user-a', watched());
  publish('user-a', watched());
  publish('user-a', watched({ mediaId: '43' }));
  publish('user-b', watched());
  publish('user-a', watched({}, true));
  publish('user-a', watched({}, true));
  publish('user-a', { kind: 'library' });
  publish('user-a', { kind: 'library' });
  await settle();
  assert.equal(sent.length, 6);
  assert.deepEqual([...new Set(sent.map((message) => message.name))], ['library:user-a', 'library:user-b']);
});

test('a real-time outage or missing key never reaches the caller', async (t) => {
  setEnv(t, { ABLY_API_KEY: 'fixture:key' });
  t.mock.method(console, 'error', () => {});
  const broken = publisher({ fail: true });
  broken.publish('user-a', { kind: 'library' });
  await broken.settle();
  process.env.ABLY_API_KEY = '';
  const unconfigured = publisher();
  unconfigured.publish('user-a', { kind: 'library' });
  await unconfigured.settle();
  assert.equal(unconfigured.sent.length, 0);
});

test('live-update tokens only allow listening to the signed-in account', async (t) => {
  setEnv(t, { ABLY_API_KEY: 'fixture:key' });
  let session = null;
  const requests = [];
  const route = load('app/api/realtime/token/route.ts', {
    'ably': { Rest: class { auth = { createTokenRequest: async (params) => { requests.push(params); return params; } }; } },
    'next/server': nextServer,
    '@/lib/env': env,
    '@/lib/api/with-api-errors': withApiErrors,
    '@/lib/auth': { auth: async () => session },
    '@/lib/rate-limit': { rateLimit: () => null },
    '@/lib/realtime/library-events': events,
  });
  assert.equal((await route.GET()).status, 401);
  session = { user: { id: 'user-a' } };
  assert.equal((await route.GET()).status, 200);
  assert.deepEqual(requests.map((request) => [request.clientId, JSON.parse(request.capability)]), [['user-a', { 'library:user-a': ['subscribe'] }]]);
});

test('a library snapshot is only returned to the account that saved it', (t) => {
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, removeItem: (key) => storage.delete(key), setItem: (key, value) => storage.set(key, value) };
  t.after(() => { delete globalThis.localStorage; });
  const cache = load('lib/media/personal-library-cache.ts');
  const data = { bookmarks: [], history: [{ mediaId: '42' }], progress: [], likes: [], trailers: [] };
  cache.writeLibrarySnapshot('user-a', data);
  assert.deepEqual(cache.readLibrarySnapshot('user-a'), data);
  assert.equal(cache.readLibrarySnapshot('user-b'), null);
  cache.clearLibrarySnapshot();
  assert.equal(cache.readLibrarySnapshot('user-a'), null);
});
