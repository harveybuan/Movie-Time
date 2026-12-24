import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadTs(relativePath, requireFn) {
  const filename = resolve(__dirname, '..', relativePath);
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const runtimeModule = { exports: {} };
  new Function('require', 'exports', 'module', compiled)(requireFn, runtimeModule.exports, runtimeModule);
  return runtimeModule.exports;
}

function loadConfigWithEnv(env) {
  const originalEnv = process.env;
  process.env = { ...originalEnv, ...env };

  try {
    return loadTs('lib/config.ts', (name) => {
      if (name === './env') return loadTs('lib/env.ts', () => { throw new Error('lib/env.ts has no imports'); });
      throw new Error(`Unexpected import: ${name}`);
    }).appConfig;
  } finally {
    process.env = originalEnv;
  }
}

test('uses the Vercel production URL when deployed with a localhost site URL', () => {
  const config = loadConfigWithEnv({
    NEXT_PUBLIC_SITE_URL: 'http://localhost:3000',
    VERCEL_PROJECT_PRODUCTION_URL: 'papiflix.vercel.app',
  });

  assert.equal(config.siteUrl, 'https://papiflix.vercel.app');
});

test('keeps an explicit non-local site URL on Vercel', () => {
  const config = loadConfigWithEnv({
    NEXT_PUBLIC_SITE_URL: 'https://watch.papiflix.example',
    VERCEL_PROJECT_PRODUCTION_URL: 'papiflix.vercel.app',
  });

  assert.equal(config.siteUrl, 'https://watch.papiflix.example');
});

test('keeps localhost for local development', () => {
  const config = loadConfigWithEnv({
    NEXT_PUBLIC_SITE_URL: 'http://localhost:3000',
    VERCEL: '',
    VERCEL_PROJECT_PRODUCTION_URL: '',
  });

  assert.equal(config.siteUrl, 'http://localhost:3000');
});

test('uses a crawler-friendly social preview asset', () => {
  const config = loadConfigWithEnv({});

  assert.deepEqual(config.socialPreviewImage, {
    alt: 'PapiFlix website preview',
    height: 630,
    path: '/icons/papiflix-social-preview-v2.jpg',
    type: 'image/jpeg',
    width: 1200,
  });
});
