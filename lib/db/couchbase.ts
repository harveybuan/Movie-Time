import { readEnv } from '@/lib/env';
import type { Bucket, Cluster, Collection, Scope } from 'couchbase';

type CouchbaseState = typeof globalThis & {
  papiflixCouchbase?: Promise<{ bucket: Bucket; cluster: Cluster; scope: Scope }>;
  papiflixCouchbaseRetryAt?: number;
};

const globalState = globalThis as CouchbaseState;

/**
 * Set explicitly instead of through the SDK's `wanDevelopment` profile, which overrides these values and waits up to
 * 120 s, holding every account request open while the database is down. A healthy connection takes about 250 ms.
 */
const TIMEOUTS = {
  bootstrapTimeout: 8_000,
  connectTimeout: 8_000,
  kvTimeout: 5_000,
  queryTimeout: 10_000,
  resolveTimeout: 5_000,
};
/** After a failed connection, requests share that failure for this long instead of each waiting for their own. */
const RETRY_COOLDOWN_MS = 10_000;

function requiredEnvironment(name: string): string {
  // readEnv strips the literal quotes Vercel/Netlify keep from pasted .env lines.
  const value = readEnv(name);
  if (!value) throw new Error(`${name} is not configured.`);
  return value;
}

function optionalEnvironment(name: string, fallback: string): string {
  return readEnv(name) ?? fallback;
}

export async function getCouchbase() {
  if (!globalState.papiflixCouchbase || Date.now() >= (globalState.papiflixCouchbaseRetryAt ?? Infinity)) {
    globalState.papiflixCouchbaseRetryAt = undefined;
    globalState.papiflixCouchbase = (async () => {
      const { connect } = await import('couchbase');
      const connectionString = requiredEnvironment('COUCHBASE_CONNECTION_STRING');
      let cluster: Cluster;
      try {
        cluster = await connect(connectionString, {
          username: requiredEnvironment('COUCHBASE_USERNAME'),
          password: requiredEnvironment('COUCHBASE_PASSWORD'),
          timeouts: TIMEOUTS,
        });
      } catch (error) {
        console.error('Couchbase bootstrap failed', {
          phase: 'connect',
          error: error instanceof Error ? error.name : 'UnknownError',
          validScheme: /^couchbases?:\/\//.test(connectionString),
          wrappedInQuotes: /^['"]|['"]$/.test(connectionString),
        });
        throw error;
      }
      try {
        const bucket = cluster.bucket(requiredEnvironment('COUCHBASE_BUCKET'));
        const scope = bucket.scope(optionalEnvironment('COUCHBASE_SCOPE', '_default'));
        return { bucket, cluster, scope };
      } catch (error) {
        console.error('Couchbase bootstrap failed', { phase: 'bucket-or-scope', error: error instanceof Error ? error.name : 'UnknownError' });
        throw error;
      }
    })().catch((error: unknown) => {
      globalState.papiflixCouchbaseRetryAt = Date.now() + RETRY_COOLDOWN_MS;
      throw error;
    });
  }

  return globalState.papiflixCouchbase;
}

export function couchbaseDocumentKey(type: string, id: string): string {
  return `${type}::${encodeURIComponent(id)}`;
}

export const MEDIA_COLLECTIONS = ['papiflix', 'papianime', 'mangadex'] as const;
export type MediaCollection = typeof MEDIA_COLLECTIONS[number];

const IDENTITY_TYPES = new Set(['user', 'account', 'session', 'verificationToken']);

export function collectionForRecord(type: string, document: Record<string, unknown> = {}): string {
  if (type === 'feedback') return 'feedback';
  if (IDENTITY_TYPES.has(type)) return 'identity';
  if (type === 'papiAnimeProgress') return 'papianime';
  const experience = document.experience;
  if (experience === 'papiflix' || experience === 'papianime') return experience;
  if (experience === 'papimanga' || experience === 'mangadex') return 'mangadex';
  const provider = document.mediaProvider;
  if (provider === 'tmdb') return 'papiflix';
  if (provider === 'anilist' || provider === 'anikoto') return 'papianime';
  if (provider === 'mangadex') return 'mangadex';
  throw new Error(`Cannot determine Couchbase collection for ${type}.`);
}

export function collectionsForRecord(type: string, filters: Record<string, unknown> = {}): string[] {
  if (type === 'feedback') return ['feedback'];
  if (IDENTITY_TYPES.has(type)) return ['identity'];
  if (type === 'papiAnimeProgress') return ['papianime'];
  if (filters.experience || filters.mediaProvider) return [collectionForRecord(type, filters)];
  return [...MEDIA_COLLECTIONS];
}

export async function getDocument<T>(type: string, id: string, routing: Record<string, unknown> = {}): Promise<T | null> {
  const { scope } = await getCouchbase();
  for (const name of collectionsForRecord(type, routing)) {
    try {
      const result = await scope.collection(name).get(couchbaseDocumentKey(type, id));
      return result.content as T;
    } catch (error) {
      if (error instanceof Error && error.name === 'DocumentNotFoundError') continue;
      throw error;
    }
  }
  return null;
}

export async function upsertDocument<T extends Record<string, unknown>>(
  type: string,
  id: string,
  document: T,
): Promise<T & { id: string; type: string }> {
  const { scope } = await getCouchbase();
  const value = { ...document, id, type };
  await scope.collection(collectionForRecord(type, value)).upsert(couchbaseDocumentKey(type, id), value);
  return value;
}

export async function insertDocument<T extends Record<string, unknown>>(
  type: string,
  id: string,
  document: T,
): Promise<T & { id: string; type: string }> {
  const { scope } = await getCouchbase();
  const value = { ...document, id, type };
  await scope.collection(collectionForRecord(type, value)).insert(couchbaseDocumentKey(type, id), value);
  return value;
}

export async function removeDocument(type: string, id: string): Promise<void> {
  const { scope } = await getCouchbase();
  for (const name of collectionsForRecord(type)) {
    try {
      await scope.collection(name).remove(couchbaseDocumentKey(type, id));
      return;
    } catch (error) {
      if (error instanceof Error && error.name === 'DocumentNotFoundError') continue;
      throw error;
    }
  }
}
