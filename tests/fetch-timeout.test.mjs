import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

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

function mockFetch(t, implementation) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = (...args) => { calls.push(args); return implementation(...args); };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

/** Resolves to 'pending' if the promise is still waiting after every upstream timeout should have fired. */
async function settleAfterTimeouts(t, promise) {
  let outcome = 'pending';
  promise.then((value) => { outcome = value; }, (error) => { outcome = error; });
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(15_000);
  }
  await new Promise((resolve) => setImmediate(resolve));
  return outcome;
}

const fetchTimeout = load('lib/fetch-timeout.ts');
const hangs = () => new Promise(() => {});

test('fetchWithTimeout rejects a stalled upstream and passes no signal, which would disable Next deduplication', async (t) => {
  const calls = mockFetch(t, hangs);
  await assert.rejects(fetchTimeout.fetchWithTimeout('https://upstream.test', { headers: { A: 'b' } }, 5), { name: 'TimeoutError' });
  assert.deepEqual(calls[0][1], { headers: { A: 'b' } });
});

test('fetchWithTimeout returns a prompt response', async (t) => {
  mockFetch(t, async () => new Response('ok'));
  assert.equal(await (await fetchTimeout.fetchWithTimeout('https://upstream.test')).text(), 'ok');
});

test('a stalled TMDB becomes an upstream failure instead of holding the request open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = mockFetch(t, hangs);
  const client = load('lib/tmdb/client.ts', {
    'server-only': {},
    './anime-filter': { isAnimeTitle: () => false },
    '@/lib/media/types': {},
    './credentials': { readTmdbCredentials: () => ({ bearerToken: 'token' }) },
    '@/lib/fetch-timeout': fetchTimeout,
  });
  const browse = await settleAfterTimeouts(t, client.requestOfficialTmdb('/trending/all/day'));
  assert.equal(browse.reason, 'upstream-error');
  const lookup = await settleAfterTimeouts(t, client.lookupTmdbMediaEntry('42', 'movie'));
  assert.notEqual(lookup, 'pending');
  assert.equal(calls.length, 3, 'the title lookup falls back to the public mirror after TMDB stalls');
});

test('a stalled AniList rejects instead of holding the request open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mockFetch(t, hangs);
  const { requestAnilist } = load('lib/anime/anilist.ts', {
    'server-only': {},
    './episodes': { isReleasedAnime: () => true },
    '@/lib/config': { appConfig: { anilistGraphqlUrl: 'https://anilist.test' } },
    '@/lib/fetch-timeout': fetchTimeout,
  });
  const outcome = await settleAfterTimeouts(t, requestAnilist('query', {}));
  assert.equal(outcome.name, 'TimeoutError');
});
