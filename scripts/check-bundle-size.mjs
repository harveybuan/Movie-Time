// Fails when a prerendered page's JavaScript outgrows its budget. Run after `next build`.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

/** Compressed KB a modern browser downloads. Raise it only for a deliberate trade-off, explained in the PR. */
const BUDGET_KB = 275;
const PAGES = { '/': 'index', '/anime': 'anime', '/manga': 'manga', '/categories': 'categories', '/my-papiflix': 'my-papiflix' };

const sizes = new Map();
function compressedSize(src) {
  if (!sizes.has(src)) sizes.set(src, gzipSync(readFileSync(`.next/${src.replace(/^\/_next\//, '').split('?')[0]}`)).length);
  return sizes.get(src);
}

for (const [route, file] of Object.entries(PAGES)) {
  const html = readFileSync(`.next/server/app/${file}.html`, 'utf8');
  const scripts = new Set([...html.matchAll(/<script\b[^>]*>/gi)].map(([tag]) => tag)
    .filter((tag) => !/\bnomodule\b/i.test(tag)) // legacy polyfills, never fetched by current browsers
    .map((tag) => tag.match(/\bsrc="(\/_next\/static\/[^"]+)"/)?.[1]).filter(Boolean));
  if (!scripts.size) throw new Error(`No scripts found for ${route}; the build output layout may have changed.`);
  const kb = [...scripts].reduce((total, src) => total + compressedSize(src), 0) / 1000;
  const over = kb > BUDGET_KB;
  console.log(`${over ? 'OVER' : 'ok  '} ${route.padEnd(14)} ${kb.toFixed(1)} KB of ${BUDGET_KB} KB (${scripts.size} files)`);
  if (over) process.exitCode = 1;
}
