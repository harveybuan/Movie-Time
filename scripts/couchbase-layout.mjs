export const COLLECTIONS = ['identity', 'papiflix', 'papianime', 'mangadex'];

export function collectionForRecord(type, document = {}) {
  if (['user', 'account', 'session', 'verificationToken'].includes(type)) return 'identity';
  if (type === 'papiAnimeProgress') return 'papianime';
  if (document.experience === 'papiflix' || document.experience === 'papianime') return document.experience;
  if (document.experience === 'papimanga' || document.experience === 'mangadex') return 'mangadex';
  if (document.mediaProvider === 'tmdb') return 'papiflix';
  if (document.mediaProvider === 'anilist') return 'papianime';
  if (document.mediaProvider === 'mangadex') return 'mangadex';
  throw new Error(`Cannot determine collection for ${type}`);
}

export { ensureIndexes, INDEXES } from '../lib/db/couchbase-indexes.mjs';
