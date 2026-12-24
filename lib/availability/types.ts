import type { LibraryMediaEntry } from '@/lib/media/types';

export type OfferKind = 'stream' | 'free' | 'rent' | 'buy';

export interface WatchOffer {
  kind: OfferKind;
  name: string;
  url: string;
}

export interface AvailabilityResponse {
  /** Two-letter country the offers apply to, or null when the visitor's country is unknown. */
  country: string | null;
  /** Offers per title key. A title that could not be checked is left out, which is not the same as having no offers. */
  titles: Record<string, WatchOffer[]>;
}

/** The API can check this many new titles in one request, so every title a page asks for gets an answer. */
export const MAX_TITLES_PER_REQUEST = 40;

type TitleIdentity = Pick<LibraryMediaEntry, 'id' | 'provider' | 'type'>;

/** Null for titles without an official-availability source, such as manga. */
export function availabilityKey(entry: TitleIdentity): string | null {
  if (!/^\d{1,10}$/.test(entry.id)) return null;
  if (entry.provider === 'tmdb') return `tmdb:${entry.type}:${entry.id}`;
  if (entry.provider === 'anilist') return `anilist:${entry.type}:${entry.id}`;
  return null;
}

export interface TitleRef {
  id: string;
  key: string;
  provider: 'tmdb' | 'anilist';
  type: 'movie' | 'tv';
}

export function parseAvailabilityKey(key: string): TitleRef | null {
  const match = /^(tmdb|anilist):(movie|tv):(\d{1,10})$/.exec(key);
  return match ? { id: match[3], key, provider: match[1] as TitleRef['provider'], type: match[2] as TitleRef['type'] } : null;
}
