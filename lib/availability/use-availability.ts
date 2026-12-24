'use client';

import { useEffect, useMemo, useSyncExternalStore } from 'react';

import type { LibraryMediaEntry } from '@/lib/media/types';

import { availabilityKey, MAX_TITLES_PER_REQUEST, type AvailabilityResponse, type WatchOffer } from './types';

type Identity = Pick<LibraryMediaEntry, 'id' | 'provider' | 'type'>;

const STORAGE_KEY = 'papiflix:availability:v1';
const FRESH_MS = 60 * 60 * 1000;
const MAX_STORED = 600;

let loaded = false;
let version = 0;
let country: string | null = null;
let flushScheduled = false;
const offersByKey = new Map<string, { at: number; offers: WatchOffer[] }>();
const queued = new Set<string>();
/** Requested on this page already; a failed or unanswered title is not retried until the next visit. */
const requested = new Set<string>();
const listeners = new Set<() => void>();

/** TMDB has no provider data for some countries. If nothing at all is on offer there, hiding titles would empty the site. */
const COUNTRY_SAMPLE = 40;
let countryCovered = true;

function notify() {
  const tmdb = [...offersByKey].filter(([key]) => key.startsWith('tmdb:'));
  countryCovered = tmdb.length < COUNTRY_SAMPLE || tmdb.some(([, value]) => value.offers.length > 0);
  version += 1;
  listeners.forEach((listener) => listener());
}

function load() {
  if (loaded || typeof window === 'undefined') return;
  loaded = true;
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as { country: string | null; entries: Array<[string, { at: number; offers: WatchOffer[] }]> } | null;
    if (!saved || !Array.isArray(saved.entries)) return;
    country = saved.country;
    for (const [key, value] of saved.entries) {
      if (Date.now() - value.at < FRESH_MS && Array.isArray(value.offers)) offersByKey.set(key, value);
    }
  } catch {
    // Availability is requested again when storage is blocked or damaged.
  }
}

function save() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ country, entries: [...offersByKey].slice(-MAX_STORED) }));
  } catch {
    // The in-memory copy still covers this page.
  }
}

async function request(keys: string[]) {
  try {
    const response = await fetch(`/api/availability?titles=${encodeURIComponent(keys.join(','))}`, { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return;
    const data = await response.json() as AvailabilityResponse;
    country = data.country;
    for (const [key, offers] of Object.entries(data.titles)) offersByKey.set(key, { at: Date.now(), offers });
    save();
    notify();
  } catch {
    // Unchecked titles stay visible.
  }
}

/** Every row and card on the page asks at once, so requests are combined. */
function enqueue(keys: string[]) {
  for (const key of keys) {
    if (!offersByKey.has(key) && !requested.has(key)) queued.add(key);
  }
  if (!queued.size || flushScheduled) return;
  flushScheduled = true;
  window.setTimeout(() => {
    flushScheduled = false;
    const all = [...queued];
    queued.clear();
    all.forEach((key) => requested.add(key));
    for (let index = 0; index < all.length; index += MAX_TITLES_PER_REQUEST) void request(all.slice(index, index + MAX_TITLES_PER_REQUEST));
  }, 0);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Saved results are read after hydration, so the first client render matches the server's.
  if (!loaded) {
    load();
    if (offersByKey.size) notify();
  }
  return () => { listeners.delete(listener); };
}

function useAvailabilityVersion(entries: readonly Identity[]) {
  const current = useSyncExternalStore(subscribe, () => version, () => 0);
  useEffect(() => {
    enqueue(entries.flatMap((entry) => availabilityKey(entry) ?? []));
  }, [entries]);
  return current;
}

/** Undefined until the title has been checked; an empty list means no official service offers it here. */
export function useWatchOffers(entry: Identity | null): { country: string | null; offers: WatchOffer[] | undefined } {
  const id = entry?.id;
  const provider = entry?.provider;
  const type = entry?.type;
  const entries = useMemo(() => id && provider && type ? [{ id, provider, type }] : [], [id, provider, type]);
  const current = useAvailabilityVersion(entries);
  return useMemo(() => {
    const key = current > 0 && entries[0] ? availabilityKey(entries[0]) : null;
    return { country, offers: key ? offersByKey.get(key)?.offers : undefined };
  }, [current, entries]);
}

/** Leaves out titles known to have no official option in the visitor's country. */
export function useOfficialTitles<T extends Identity>(entries: T[], enabled = true): T[] {
  const current = useAvailabilityVersion(entries);
  return useMemo(() => {
    if (!enabled || current === 0) return entries;
    return entries.filter((entry) => {
      const key = availabilityKey(entry);
      return !key || (key.startsWith('tmdb:') && !countryCovered) || offersByKey.get(key)?.offers.length !== 0;
    });
  }, [current, enabled, entries]);
}
