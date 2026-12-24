import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';

import { withApiErrors } from '@/lib/api/with-api-errors';
import { getCouchbase } from '@/lib/db/couchbase';
import { ensureIndexes } from '@/lib/db/couchbase-indexes.mjs';
import { readEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const HEARTBEAT_KEY = 'system::heartbeat';

function isAuthorized(request: Request): boolean {
  const secret = readEnv('CRON_SECRET');
  if (!secret) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(request.headers.get('authorization') ?? ''), digest(`Bearer ${secret}`));
}

async function timed(operation: () => Promise<unknown>): Promise<number> {
  const startedAt = performance.now();
  await operation();
  return Math.round(performance.now() - startedAt);
}

/**
 * Runs daily (vercel.json). Couchbase turns a free cluster off after 72 hours without activity, so this writes and reads
 * a record even when nobody visits. It cannot wake a cluster that is already off; that is done in Capella.
 */
async function handleGET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!isAuthorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });

  const connectMs = await timed(getCouchbase);
  const { bucket, cluster, scope } = await getCouchbase();
  const identity = scope.collection('identity');
  const writeMs = await timed(() => identity.upsert(HEARTBEAT_KEY, { type: 'systemHeartbeat', pingedAt: new Date().toISOString() }));
  const readMs = await timed(() => identity.get(HEARTBEAT_KEY));
  const queryMs = await timed(() => cluster.query('SELECT RAW 1'));

  // The ping has already succeeded, so an index problem is reported without failing the job.
  const indexes = await ensureIndexes(cluster, bucket.name, scope.name)
    .catch((error: unknown) => ({ failed: [error instanceof Error ? error.name : 'UnknownError'] }));

  const report = { ok: true, connectMs, writeMs, readMs, queryMs, indexes };
  console.log('Database keep-awake', JSON.stringify(report));
  return NextResponse.json(report, { headers });
}

export const GET = withApiErrors('GET /api/cron/database', handleGET);
