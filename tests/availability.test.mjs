import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(path, stubs = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const runtimeModule = { exports: {} };
  new Function('require', 'exports', 'module', output)((name) => {
    if (!(name in stubs)) throw new Error(`Unexpected import: ${name}`);
    return stubs[name];
  }, runtimeModule.exports, runtimeModule);
  return runtimeModule.exports;
}

const nextServer = { NextResponse: { json: (body, init) => Response.json(body, init) } };
const withApiErrors = load('lib/api/with-api-errors.ts', { 'next/server': nextServer });
const types = load('lib/availability/types.ts');
const failure = { ok: false };

function sourcesWith({ tmdb = async () => failure, anilist = async () => ({ Page: { media: [] } }) } = {}) {
  return load('lib/availability/sources.ts', {
    'server-only': {},
    '@/lib/anime/anilist': { requestAnilist: anilist },
    '@/lib/tmdb/client': { isTmdbFailure: (value) => value?.ok === false, requestOfficialTmdb: tmdb },
  });
}

function storeWith({ records = new Map(), ...upstream } = {}) {
  const store = load('lib/availability/store.ts', {
    'server-only': {},
    '@/lib/db/records': {
      readRecord: async (_type, key) => { if (records.offline) throw new Error('offline'); return records.get(key) ?? null; },
      saveRecord: async (_type, key, value) => { if (records.offline) throw new Error('offline'); records.set(key, value); },
    },
    './sources': sourcesWith(upstream),
  });
  return { records, store };
}

const title = (key) => types.parseAvailabilityKey(key);
const providers = (names, country = 'PH') => ({ results: { [country]: { link: 'https://www.themoviedb.org/movie/1/watch', flatrate: names.map((provider_name) => ({ provider_name })) } } });

test('title keys accept only movies, shows and anime with numeric ids', () => {
  assert.equal(types.availabilityKey({ id: '42', provider: 'tmdb', type: 'movie' }), 'tmdb:movie:42');
  assert.equal(types.availabilityKey({ id: '42', provider: 'mangadex', type: 'tv' }), null);
  assert.equal(types.availabilityKey({ id: '../42', provider: 'tmdb', type: 'movie' }), null);
  for (const key of ['tmdb:movie:', 'tmdb:person:1', 'mangadex:tv:1', 'tmdb:movie:1/../2']) assert.equal(types.parseAvailabilityKey(key), null, key);
});

test('TMDB offers are grouped by country with included streaming first', () => {
  const { mapTmdbOffers } = sourcesWith();
  const offers = mapTmdbOffers({
    PH: {
      link: 'https://www.themoviedb.org/movie/1/watch?locale=PH',
      buy: [{ provider_name: 'Apple TV' }], rent: [{ provider_name: 'Apple TV' }],
      flatrate: [{ provider_name: 'Second', display_priority: 9 }, { provider_name: 'Netflix', display_priority: 1 }, { provider_name: 'Netflix', display_priority: 2 }],
    },
    US: { link: 'https://www.themoviedb.org/movie/1/watch?locale=US' },
    FR: { link: 'javascript:alert(1)', flatrate: [{ provider_name: 'Bad' }] },
  });
  assert.deepEqual(Object.keys(offers), ['PH']);
  assert.deepEqual(offers.PH.map((offer) => `${offer.kind} ${offer.name}`), ['stream Netflix', 'stream Second', 'rent Apple TV', 'buy Apple TV']);
});

test('anime offers keep only working official streaming links', () => {
  const { mapAnilistOffers } = sourcesWith();
  assert.deepEqual(mapAnilistOffers([
    { site: 'Crunchyroll', type: 'STREAMING', url: 'http://www.crunchyroll.com/series/1' },
    { site: 'Official Site', type: 'INFO', url: 'https://example.com' },
    { site: 'Gone', type: 'STREAMING', url: 'https://example.com', isDisabled: true },
    { site: 'Unsafe', type: 'STREAMING', url: 'javascript:alert(1)' },
  ]), { '*': [{ kind: 'stream', name: 'Crunchyroll', url: 'https://www.crunchyroll.com/series/1' }] });
  assert.deepEqual(mapAnilistOffers([]), {});
});

test('a failed lookup is never recorded as unavailable', async () => {
  const { records, store } = storeWith({ anilist: async () => { throw new Error('busy'); } });
  const result = await store.getAvailability([title('tmdb:movie:1'), title('anilist:tv:2')], 1_000);
  assert.equal(result.size, 0);
  assert.equal(records.size, 0);
});

test('recent results need no lookup, while new and expired ones are checked', async () => {
  const requests = [];
  const { records, store } = storeWith({ tmdb: async (path) => { requests.push(path); return providers(['Netflix']); } });
  records.set('tmdb:movie:1', { checkedAt: new Date().toISOString(), offers: {} });
  records.set('tmdb:movie:3', { checkedAt: new Date(Date.now() - 4 * store.REFRESH_AFTER_MS).toISOString(), offers: {} });
  const result = await store.getAvailability(['1', '2', '3'].map((id) => title(`tmdb:movie:${id}`)), 1_000);
  assert.deepEqual(requests, ['/movie/2/watch/providers', '/movie/3/watch/providers']);
  assert.equal(result.get('tmdb:movie:3').offers.PH[0].name, 'Netflix');
  assert.equal(records.get('tmdb:movie:2').mediaProvider, 'tmdb');
});

test('an expired result stands when it cannot be checked again', async () => {
  const { records, store } = storeWith();
  records.set('tmdb:movie:3', { checkedAt: '2026-01-01T00:00:00Z', offers: { PH: [{ kind: 'stream', name: 'Netflix' }] } });
  const result = await store.getAvailability([title('tmdb:movie:3')], 1_000);
  assert.equal(result.get('tmdb:movie:3').offers.PH[0].name, 'Netflix');
});

test('titles are still checked while the database is offline', async () => {
  const { store } = storeWith({ records: Object.assign(new Map(), { offline: true }), tmdb: async () => providers(['Netflix']) });
  const result = await store.getAvailability([title('tmdb:movie:1')], 1_000);
  assert.equal(result.get('tmdb:movie:1').offers.PH[0].name, 'Netflix');
});

test('the background check skips recent results and asks AniList in batches', async () => {
  const batches = [];
  const { records, store } = storeWith({
    anilist: async (_query, { ids }) => { batches.push(ids.length); return { Page: { media: ids.map((id) => ({ id, externalLinks: [] })) } }; },
    tmdb: async () => providers(['Netflix']),
  });
  records.set('tmdb:movie:1', { checkedAt: new Date().toISOString(), offers: {} });
  records.set('tmdb:movie:2', { checkedAt: new Date(Date.now() - 2 * store.REFRESH_AFTER_MS).toISOString(), offers: {} });
  const anime = Array.from({ length: 60 }, (_, index) => title(`anilist:tv:${index + 1}`));
  const report = await store.refreshAvailability([title('tmdb:movie:1'), title('tmdb:movie:2'), ...anime], 5_000);
  assert.deepEqual(report, { checked: 61, due: 61, titles: 62 });
  assert.deepEqual(batches, [50, 10]);
  assert.equal(records.get('tmdb:movie:2').offers.PH[0].name, 'Netflix');
});

function route(availability, covered = true) {
  return load('app/api/availability/route.ts', {
    'next/server': nextServer,
    '@/lib/api/with-api-errors': withApiErrors,
    '@/lib/availability/sources': { isCountryCovered: async () => covered },
    '@/lib/availability/store': { getAvailability: async () => availability },
    '@/lib/availability/types': types,
    '@/lib/rate-limit': { clientIp: () => 'fixture', rateLimit: () => null },
  });
}
const ask = (titles, country) => new Request(`http://localhost/api/availability?titles=${titles}`, { headers: country ? { 'x-vercel-ip-country': country } : {} });

test('the availability API answers for the visitor’s country only', async () => {
  const offer = { kind: 'stream', name: 'Netflix', url: 'https://example.com/' };
  const api = route(new Map([
    ['tmdb:movie:1', { offers: { PH: [offer] } }],
    ['tmdb:movie:2', { offers: { US: [offer] } }],
    ['anilist:tv:3', { offers: { '*': [offer] } }],
  ]));
  const keys = 'tmdb:movie:1,tmdb:movie:2,anilist:tv:3';
  assert.deepEqual(await (await api.GET(ask(keys, 'PH'))).json(), { country: 'PH', titles: { 'tmdb:movie:1': [offer], 'tmdb:movie:2': [], 'anilist:tv:3': [offer] } });
  // Without a country nothing may be reported as unavailable on TMDB's behalf.
  assert.deepEqual(await (await api.GET(ask(keys))).json(), { country: null, titles: { 'anilist:tv:3': [offer] } });
});

test('nothing is reported unavailable where TMDB has no data or gave no answer', async () => {
  for (const covered of [false, null]) {
    const offer = { kind: 'rent', name: 'Apple TV', url: 'https://example.com/' };
    const api = route(new Map([['tmdb:movie:1', { offers: { XX: [offer] } }], ['tmdb:movie:2', { offers: {} }]]), covered);
    assert.deepEqual((await (await api.GET(ask('tmdb:movie:1,tmdb:movie:2', 'XX'))).json()).titles, { 'tmdb:movie:1': [offer] });
  }
});

test('the availability API rejects malformed and oversized requests', async () => {
  const api = route(new Map());
  assert.equal((await api.GET(ask(''))).status, 400);
  assert.equal((await api.GET(ask('tmdb:movie:1,evil'))).status, 400);
  const many = Array.from({ length: types.MAX_TITLES_PER_REQUEST + 1 }, (_, index) => `tmdb:movie:${index + 1}`).join(',');
  assert.equal((await api.GET(ask(many))).status, 400);
});

test('titles without an answer are not requested in a loop, but can be asked for again later', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const requests = [];
  const previous = { fetch: globalThis.fetch, window: globalThis.window };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.window = { setTimeout: (run) => queueMicrotask(run) };
  globalThis.fetch = async (url) => { requests.push(url); return Response.json({ country: null, titles: {} }); };
  const client = load('lib/availability/use-availability.ts', {
    './types': types,
    react: { useEffect: (run) => { run(); }, useMemo: (run) => run(), useSyncExternalStore: (_subscribe, read) => read() },
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const render = async () => { const shown = client.useWatchOffers({ id: '1', provider: 'tmdb', type: 'movie' }); await settle(); return shown; };
  for (let index = 0; index < 5; index += 1) assert.equal((await render()).offers, undefined);
  assert.equal(requests.length, 1);
  t.mock.timers.tick(31_000);
  await render();
  assert.equal(requests.length, 2);
});
