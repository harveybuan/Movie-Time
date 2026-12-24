import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

import { CHECKS, runCheck, toMarkdown } from '../scripts/health-check.mjs';

const script = (name) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'maintenance-'));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  return directory;
}

function runScript(name, cwd, { args = [], env = {} } = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [script(name), ...args], { cwd, env: { ...process.env, ...env } }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, output: stdout + stderr });
    });
  });
}

async function serve(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

const find = (path) => CHECKS.find((check) => check.path === path);
const json = (response, body, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };

test('sign-in check catches a localhost callback URL and a missing provider', async (t) => {
  let callbackUrl = 'http://localhost:3000/api/auth/callback/google';
  const baseUrl = await serve(t, (_, response) => json(response, callbackUrl ? { google: { callbackUrl } } : {}));
  assert.match((await runCheck(baseUrl, find('/api/auth/providers'))).detail, /localhost:3000: check AUTH_URL/);
  callbackUrl = `${baseUrl}/api/auth/callback/google`;
  assert.equal((await runCheck(baseUrl, find('/api/auth/providers'))).status, 'ok');
  callbackUrl = null;
  assert.match((await runCheck(baseUrl, find('/api/auth/providers'))).detail, /provider is missing/);
});

test('one dropped request is reported but does not fail a check; repeated failures do', async (t) => {
  let failures = 1;
  const baseUrl = await serve(t, (_, response) => (failures-- > 0 ? json(response, {}, 503) : json(response, { posts: [] })));
  const flaky = await runCheck(baseUrl, find('/api/announcements'));
  assert.equal(flaky.status, 'ok');
  assert.match(flaky.detail, /1 of 3 requests failed/);
  failures = 2;
  assert.equal((await runCheck(baseUrl, find('/api/announcements'))).status, 'fail');
});

test('slow responses and API errors behind HTTP 200 are both caught', async (t) => {
  const baseUrl = await serve(t, (_, response) => setTimeout(() => json(response, { data: [], error: 'upstream | down' }), 15));
  assert.equal((await runCheck(baseUrl, { ...find('/api/bookmarks'), slowMs: 1, status: 200 })).status, 'slow');
  const search = await runCheck(baseUrl, find('/api/media?q=matrix'));
  assert.equal(search.status, 'fail');
  assert.match(toMarkdown(baseUrl, [search]), /upstream \\\| down/);
});

test('bundle budget ignores legacy polyfills and fails a page that outgrows it', async (t) => {
  const cwd = workspace(t);
  mkdirSync(join(cwd, '.next/server/app'), { recursive: true });
  mkdirSync(join(cwd, '.next/static'), { recursive: true });
  writeFileSync(join(cwd, '.next/static/app.js'), 'small');
  writeFileSync(join(cwd, '.next/static/large.js'), randomBytes(400_000));
  const html = (extra) => `<script src="/_next/static/app.js" async=""></script><script src="/_next/static/large.js" ${extra}></script>`;
  for (const page of ['index', 'anime', 'manga', 'categories', 'my-papiflix']) writeFileSync(join(cwd, `.next/server/app/${page}.html`), html('noModule=""'));
  assert.equal((await runScript('check-bundle-size.mjs', cwd)).code, 0);
  writeFileSync(join(cwd, '.next/server/app/anime.html'), html(''));
  const over = await runScript('check-bundle-size.mjs', cwd);
  assert.equal(over.code, 1);
  assert.match(over.output, /OVER \/anime/);
});

test('Lighthouse report uses the median run and survives a page that cannot be measured', { skip: process.platform === 'win32' }, async (t) => {
  const cwd = workspace(t);
  // Stands in for `npx lighthouse`: scores 0.9, 0.5, 0.7 per page, and a trace failure for /manga.
  writeFileSync(join(cwd, 'npx'), `#!/usr/bin/env node
const args = process.argv.slice(2);
const output = args.find((arg) => arg.startsWith('--output-path=')).slice(14);
const score = [0.9, 0.5, 0.7][Number(output.match(/-(\\d)\\.json$/)[1])];
const failed = args.some((arg) => arg.endsWith('/manga'));
require('fs').writeFileSync(output, JSON.stringify({
  runtimeError: failed ? { message: 'NO_NAVSTART' } : undefined,
  categories: { performance: { score } },
  audits: {
    'largest-contentful-paint': { id: 'largest-contentful-paint', score, displayValue: score + ' s' },
    'unused-javascript': { id: 'unused-javascript', title: 'Reduce unused JavaScript', score: 0, displayValue: 'Est savings of 90 KiB', metricSavings: { LCP: 300 }, details: {} },
  },
}));
`);
  chmodSync(join(cwd, 'npx'), 0o755);
  const result = await runScript('lighthouse-report.mjs', cwd, { args: ['https://site.test'], env: { PATH: `${cwd}${delimiter}${process.env.PATH}` } });
  const report = readFileSync(join(cwd, 'lighthouse-report.md'), 'utf8');
  assert.match(report, /\| \/ \| 70 \| 0\.7 s \|/);
  assert.match(report, /\*\*Reduce unused JavaScript\*\* \(`unused-javascript`\) Est savings of 90 KiB/);
  assert.match(report, /\| \/manga \| failed \|/);
  assert.equal(result.code, 1);
});
