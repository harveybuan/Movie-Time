import type { PersonalLibraryData } from './personal-library';

const CACHE_KEY = 'papiflix:library-snapshot:v1';
const LIBRARY_KEYS = ['bookmarks', 'history', 'progress', 'likes', 'trailers'] as const;

export function isPersonalLibrary(value: unknown): value is PersonalLibraryData {
  return typeof value === 'object' && value !== null &&
    LIBRARY_KEYS.every((key) => Array.isArray((value as Record<string, unknown>)[key]));
}

/** The last library this account loaded here, so the page has content while the fresh copy arrives. */
export function readLibrarySnapshot(userId: string): PersonalLibraryData | null {
  try {
    const snapshot = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as { data?: unknown; owner?: string } | null;
    return snapshot?.owner === userId && isPersonalLibrary(snapshot.data) ? snapshot.data : null;
  } catch {
    return null;
  }
}

export function writeLibrarySnapshot(userId: string, data: PersonalLibraryData) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ data, owner: userId }));
  } catch {
    // Storage is full or blocked: the page still works, it just loads without a snapshot next time.
    clearLibrarySnapshot();
  }
}

export function clearLibrarySnapshot() {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    // Nothing was stored if storage is blocked.
  }
}
