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

const env = load('lib/env.ts');
const quiet = (fn) => { const warn = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = warn; } };

test('cleanEnvValue strips whitespace and literal dashboard quotes', () => {
  assert.equal(env.cleanEnvValue('  "abc"  '), 'abc');
  assert.equal(env.cleanEnvValue("'abc'"), 'abc');
  assert.equal(env.cleanEnvValue('"'), '"');
  assert.equal(env.cleanEnvValue('""'), null);
  assert.equal(env.cleanEnvValue(undefined), null);
});

test('quoted AUTH_URL and secrets are repaired so Auth.js can parse them', () => {
  const source = { AUTH_URL: '"https://papiflix.example"', AUTH_SECRET: '"s3cret"', AUTH_TRUST_HOST: '"true"' };
  env.normalizeAuthEnvironment(source);
  assert.deepEqual(source, { AUTH_URL: 'https://papiflix.example', AUTH_SECRET: 's3cret', AUTH_TRUST_HOST: 'true' });
});

test('a localhost AUTH_URL is dropped on hosted deployments but kept locally', () => {
  const hosted = { AUTH_URL: 'http://localhost:3000', VERCEL: '1' };
  quiet(() => env.normalizeAuthEnvironment(hosted));
  assert.equal(hosted.AUTH_URL, undefined);

  const local = { AUTH_URL: 'http://localhost:3000' };
  env.normalizeAuthEnvironment(local);
  assert.equal(local.AUTH_URL, 'http://localhost:3000');
});

test('an unparseable AUTH_URL is dropped instead of crashing every auth request', () => {
  const source = { NEXTAUTH_URL: 'papiflix.example' };
  quiet(() => env.normalizeAuthEnvironment(source));
  assert.equal(source.NEXTAUTH_URL, undefined);
});

test('Netlify gets AUTH_TRUST_HOST so Auth.js does not reject the host', () => {
  const source = { NETLIFY: 'true' };
  env.normalizeAuthEnvironment(source);
  assert.equal(source.AUTH_TRUST_HOST, 'true');
});

test('withApiErrors turns a thrown handler into a JSON 503', async () => {
  const { withApiErrors } = load('lib/api/with-api-errors.ts', { 'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } } });
  const error = console.error; console.error = () => {};
  try {
    const response = await withApiErrors('GET /fixture', async () => { throw new Error('Couchbase down'); })();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.match((await response.json()).error, /temporarily unavailable/);
  } finally { console.error = error; }
  const ok = await withApiErrors('GET /fixture', async () => Response.json({ ok: true }))();
  assert.equal(ok.status, 200);
});
