// Read-only production probe: `node scripts/health-check.mjs [baseUrl]`.
// Exits 1 when a check fails, and writes health-report.md / health-report.json for the workflow and for Claude.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEFAULT_BASE_URL = 'https://papiflix.vercel.app';
const REQUEST_TIMEOUT_MS = 20_000;
const SAMPLES = 3;

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const page = (path) => ({
  name: `Page ${path}`, path, slowMs: 2_500, status: 200,
  verify: ({ text }) => expect(text.includes('<html'), 'response is not an HTML page'),
});
const search = (name, path) => ({
  name, path, slowMs: 4_000, status: 200,
  verify: ({ json }) => {
    expect(!json?.error, `API reported: ${json?.error}`);
    expect(json?.data?.length > 0, 'search returned no titles');
  },
});

export const CHECKS = [
  page('/'), page('/anime'), page('/manga'), page('/categories'),
  {
    name: 'Google sign-in', path: '/api/auth/providers', slowMs: 2_500, status: 200,
    verify: ({ json, baseUrl }) => {
      expect(json?.google, 'Google provider is missing: check AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET');
      const origin = new URL(json.google.callbackUrl).origin;
      expect(origin === new URL(baseUrl).origin, `callback URL points at ${origin}: check AUTH_URL`);
    },
  },
  {
    name: 'Session API', path: '/api/auth/session', slowMs: 2_500, status: 200,
    verify: ({ json }) => expect(json !== undefined, 'response is not JSON: check AUTH_SECRET'),
  },
  {
    // Reads Couchbase on every call and answers 503 when it cannot.
    name: 'Database (announcements)', path: '/api/announcements', slowMs: 3_000, status: 200,
    verify: ({ json }) => expect(Array.isArray(json?.posts), 'posts are missing'),
  },
  {
    name: 'Account API rejects guests', path: '/api/bookmarks', slowMs: 2_500, status: 401,
    verify: ({ json }) => expect(json !== undefined, 'response is not JSON'),
  },
  search('Movie search (TMDB)', '/api/media?q=matrix'),
  search('Anime search (AniList)', '/api/anime?q=naruto'),
  search('Manga search (MangaDex)', '/api/manga?q=berserk'),
];

async function sample(baseUrl, check) {
  const startedAt = performance.now();
  try {
    const response = await fetch(new URL(check.path, baseUrl), {
      headers: { 'User-Agent': 'papiflix-health-check' },
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    const ms = Math.round(performance.now() - startedAt);
    let json;
    try { json = JSON.parse(text); } catch { /* HTML pages, or an error page where JSON was expected */ }
    try {
      expect(response.status === check.status, `expected HTTP ${check.status}, got ${response.status}`);
      check.verify({ baseUrl, json, text });
      return { ms };
    } catch (error) {
      return { error: error.message, ms };
    }
  } catch (error) {
    return { error: error.name === 'TimeoutError' ? `no response in ${REQUEST_TIMEOUT_MS / 1000}s` : `request failed (${error.cause?.code ?? error.message})`, ms: Math.round(performance.now() - startedAt) };
  }
}

/** A check fails only when most samples do, so a single dropped request never opens an incident. */
export async function runCheck(baseUrl, check, samples = SAMPLES) {
  const results = [];
  for (let i = 0; i < samples; i += 1) results.push(await sample(baseUrl, check));
  const errors = results.filter((result) => result.error);
  const medianMs = results.map((result) => result.ms).sort((a, b) => a - b)[Math.floor(samples / 2)];
  const summary = { firstMs: results[0].ms, medianMs, name: check.name, path: check.path };
  if (errors.length > samples / 2) return { ...summary, detail: errors[0].error, status: 'fail' };
  if (medianMs > check.slowMs) return { ...summary, detail: `median ${medianMs} ms is over the ${check.slowMs} ms limit`, status: 'slow' };
  return { ...summary, detail: errors.length ? `${errors.length} of ${samples} requests failed: ${errors[0].error}` : '', status: 'ok' };
}

export function toMarkdown(baseUrl, results) {
  const icon = { fail: '❌ failing', ok: '✅ ok', slow: '🐢 slow' };
  const cell = (value) => String(value).replaceAll('|', '\\|').replace(/\s+/g, ' ').slice(0, 200);
  return [
    `Checked ${baseUrl} at ${new Date().toISOString()}.`,
    '',
    '| Check | Status | First | Median | Detail |',
    '| --- | --- | ---: | ---: | --- |',
    ...results.map((result) => `| ${cell(result.name)} | ${icon[result.status]} | ${result.firstMs} ms | ${result.medianMs} ms | ${cell(result.detail)} |`),
    '',
  ].join('\n');
}

async function main() {
  const baseUrl = process.argv[2] || process.env.PRODUCTION_URL || DEFAULT_BASE_URL;
  const results = await Promise.all(CHECKS.map((check) => runCheck(baseUrl, check)));
  const report = toMarkdown(baseUrl, results);
  writeFileSync('health-report.md', report);
  writeFileSync('health-report.json', JSON.stringify({ baseUrl, results }, null, 2));
  console.log(report);
  if (results.some((result) => result.status !== 'ok')) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
