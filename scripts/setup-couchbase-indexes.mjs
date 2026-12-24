import 'dotenv/config';

import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { ensureIndexes } from './couchbase-layout.mjs';

const require = createRequire(import.meta.url);
const couchbase = require('couchbase');
const logPath = process.env.COUCHBASE_MIGRATION_AUDIT_LOG?.trim()
  || new URL('../couchbase-migration-audit.log', import.meta.url);

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not configured.`);
  return value;
}

async function main() {
  const cluster = await couchbase.connect(required('COUCHBASE_CONNECTION_STRING'), {
    username: required('COUCHBASE_USERNAME'),
    password: required('COUCHBASE_PASSWORD'),
    configProfile: 'wanDevelopment',
  });

  try {
    const report = await ensureIndexes(cluster, required('COUCHBASE_BUCKET'), process.env.COUCHBASE_SCOPE?.trim() || '_default');
    appendFileSync(logPath, `\n[${new Date().toISOString()}] Papiflix Couchbase index setup\nResult: ${JSON.stringify(report)}\n`);
    console.log(JSON.stringify(report, null, 2));
    if (report.failed.length) process.exitCode = 1;
  } finally {
    await cluster.close();
  }
}

main().catch((error) => {
  console.error('Couchbase index setup failed:', error.name || 'Error');
  process.exitCode = 1;
});
