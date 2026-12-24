'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSession } from 'next-auth/react';

import type { LibraryMediaEntry, MediaEntry, MediaExperience } from '@/lib/media/types';
import {
  MAX_RECENTLY_WATCHED,
  buildEpisodeKey,
  mergeRecentlyWatched,
  serverEntryToClient,
  watchedEpisodesFromProgress,
  type RecentlyWatchedEntry,
  type RecentlyWatchedNamespace,
  type ServerWatchHistoryEntry,
  type ServerWatchProgressEntry,
} from '@/lib/hooks/recently-watched-merge';
import {
  addRecentlyWatchedTombstone,
  buildTombstoneFilter,
  clearRecentlyWatchedTombstone,
  readRecentlyWatchedTombstones,
  type RecentlyWatchedTombstone,
} from '@/lib/hooks/recently-watched-tombstones';
import { clearLibrarySnapshot } from '@/lib/media/personal-library-cache';

const HISTORY_OWNER_KEY = 'papiflix:history-owner';
const MAX_COOKIE_LENGTH = 3800;
const EMPTY_RECENTLY_WATCHED: RecentlyWatchedEntry[] = [];
const EMPTY_WATCHED_EPISODES = new Set<string>();

export type {
  RecentlyWatchedEntry,
  ServerWatchHistoryEntry,
  ServerWatchProgressEntry,
  RecentlyWatchedNamespace,
} from '@/lib/hooks/recently-watched-merge';
export {
  buildEpisodeKey,
  mergeRecentlyWatched,
  serverEntryToClient,
  watchedEpisodesFromProgress,
} from '@/lib/hooks/recently-watched-merge';

interface TrackPlaybackOptions {
  durationSeconds?: number;
  episode?: string;
  progressPercent?: number;
  progressSeconds?: number;
  season?: string;
}

interface NamespaceKeys {
  eventName: string;
  homeScrollKey: string;
  recentlyWatchedCookie: string;
  recentlyWatchedStorageKey: string;
  restoreHomeScrollKey: string;
  watchedEpisodesStorageKey: string;
  watchedEpisodesEventName: string;
}

const rawValueCache = new Map<RecentlyWatchedNamespace, string>();
const entryCache = new Map<RecentlyWatchedNamespace, RecentlyWatchedEntry[]>();
const watchedEpisodesRawValueCache = new Map<RecentlyWatchedNamespace, string>();
const watchedEpisodesSetCache = new Map<RecentlyWatchedNamespace, Map<string, Set<string>>>();
const serverHydratedNamespace = new Set<RecentlyWatchedNamespace>();
const pendingWatchWrites = new Map<string, { entry: RecentlyWatchedEntry; namespace: RecentlyWatchedNamespace; active: boolean }>();
const ALL_NAMESPACES = ['papiflix', 'papianime', 'papimanga'] as const satisfies readonly RecentlyWatchedNamespace[];
// Local entries last watched before this time are already on the server, so a server list
// without them means they were removed on another device.
const serverBaseline = new Map<RecentlyWatchedNamespace, number>();
const uploadedUsers = new Set<string>();
// When each title was last watched according to the most recent server list, so only newer local entries are uploaded.
const serverWatchedAt = new Map<RecentlyWatchedNamespace, Map<string, number>>();

// Titles removed here or on another device, so a list requested before the removal cannot bring them back.
const removedAt = new Map<string, number>();

function historyKey(entry: Pick<RecentlyWatchedEntry, 'id' | 'provider' | 'type'>) {
  return `${entry.provider}:${entry.type}:${entry.id}`;
}

function entriesToUpload(namespace: RecentlyWatchedNamespace) {
  const known = serverWatchedAt.get(namespace);
  return getRecentlyWatchedSnapshot(namespace).filter((entry) => entry.watchedAt > (known?.get(historyKey(entry)) ?? 0));
}

/** History left behind by an account whose session ended must not be shown to, or uploaded into, the next one. */
function claimLocalHistory(userId: string) {
  try {
    const owner = localStorage.getItem(HISTORY_OWNER_KEY);
    if (owner && owner !== userId) clearAccountWatchHistory();
    localStorage.setItem(HISTORY_OWNER_KEY, userId);
  } catch {
    // Without storage there is no earlier account's history to separate.
  }
}

async function pushNamespaceToServer(namespace: RecentlyWatchedNamespace) {
  const startedAt = Date.now();
  const localEntries = entriesToUpload(namespace);
  if (localEntries.length > 0) {
    const response = await fetch('/api/watch-history/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        entries: localEntries.map((entry) => ({ ...entry, experience: namespace })),
      }),
    });
    if (!response.ok) return;
    const result = await response.json() as { failed?: number };
    if (result.failed) return;
  }
  serverBaseline.set(namespace, startedAt);
}

function isWritePending(namespace: RecentlyWatchedNamespace, entry: RecentlyWatchedEntry) {
  return pendingWatchWrites.has(`${namespace}:${entry.provider}:${entry.type}:${entry.id}`);
}

function queueWatchWrite(entry: RecentlyWatchedEntry, namespace: RecentlyWatchedNamespace) {
  const key = `${namespace}:${entry.provider}:${entry.type}:${entry.id}`;
  const pending = pendingWatchWrites.get(key) ?? { entry, namespace, active: false };
  pending.entry = entry;
  pendingWatchWrites.set(key, pending);
  if (pending.active) return;

  pending.active = true;
  void (async () => {
    try {
      while (pendingWatchWrites.get(key) === pending) {
        const next = pending.entry;
        const response = await fetch('/api/watch-history', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entry: next, experience: namespace }),
        });
        if (!response.ok) break;
        if (pending.entry === next) break;
      }
    } catch {
      // The local entry remains available for the next account sync.
    } finally {
      if (pendingWatchWrites.get(key) === pending) pendingWatchWrites.delete(key);
      pending.active = false;
    }
  })();
}

function getNamespacePrefix(namespace: RecentlyWatchedNamespace): string {
  if (namespace === 'papianime') {
    return 'papianime';
  }

  if (namespace === 'papimanga') {
    return 'papimanga';
  }

  return 'papiflix';
}

function getNamespaceKeys(namespace: RecentlyWatchedNamespace): NamespaceKeys {
  const prefix = getNamespacePrefix(namespace);

  return {
    eventName: `${prefix}-recently-watched-change`,
    homeScrollKey: `${prefix}-home-scroll-y`,
    recentlyWatchedCookie: `${prefix}_recently_watched_v1`,
    recentlyWatchedStorageKey: `${prefix}-recently-watched-v1`,
    restoreHomeScrollKey: `${prefix}-restore-home-scroll`,
    watchedEpisodesStorageKey: `${prefix}-watched-episodes-v1`,
    watchedEpisodesEventName: `${prefix}-watched-episodes-change`,
  };
}

function getCachedRawValue(namespace: RecentlyWatchedNamespace): string {
  return rawValueCache.get(namespace) ?? '';
}

function setCachedRawValue(namespace: RecentlyWatchedNamespace, value: string) {
  rawValueCache.set(namespace, value);
}

function getCachedEntries(namespace: RecentlyWatchedNamespace): RecentlyWatchedEntry[] {
  return entryCache.get(namespace) ?? EMPTY_RECENTLY_WATCHED;
}

function setCachedEntries(namespace: RecentlyWatchedNamespace, entries: RecentlyWatchedEntry[]) {
  entryCache.set(namespace, entries);
}

function getCachedWatchedEpisodesRawValue(namespace: RecentlyWatchedNamespace): string {
  return watchedEpisodesRawValueCache.get(namespace) ?? '';
}

function setCachedWatchedEpisodesRawValue(namespace: RecentlyWatchedNamespace, value: string) {
  watchedEpisodesRawValueCache.set(namespace, value);
}

function getCachedWatchedEpisodeSets(namespace: RecentlyWatchedNamespace): Map<string, Set<string>> {
  return watchedEpisodesSetCache.get(namespace) ?? new Map<string, Set<string>>();
}

function setCachedWatchedEpisodeSets(namespace: RecentlyWatchedNamespace, value: Map<string, Set<string>>) {
  watchedEpisodesSetCache.set(namespace, value);
}

function isBrowser() {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function buildEpisodeStorageKey(season: string | undefined, episode: string | undefined): string | null {
  return buildEpisodeKey(season, episode);
}

function normalizeEntry(value: unknown): RecentlyWatchedEntry | null {
  if (!value || typeof value !== 'object') return null;

  const entry = value as Partial<RecentlyWatchedEntry>;
  if (
    typeof entry.id !== 'string' ||
    typeof entry.title !== 'string' ||
    typeof entry.provider !== 'string' ||
    (entry.type !== 'movie' && entry.type !== 'tv')
  ) {
    return null;
  }

  return {
    animeFormat: typeof entry.animeFormat === 'string' ? entry.animeFormat : undefined,
    anilistId: typeof entry.anilistId === 'string' ? entry.anilistId : undefined,
    backdropUrl: typeof entry.backdropUrl === 'string' ? entry.backdropUrl : undefined,
    defaultLanguage: entry.defaultLanguage === 'dub' ? 'dub' : entry.defaultLanguage === 'sub' ? 'sub' : undefined,
    durationSeconds: typeof entry.durationSeconds === 'number' ? entry.durationSeconds : undefined,
    episode: typeof entry.episode === 'string' ? entry.episode : undefined,
    episodeCount: typeof entry.episodeCount === 'number' ? entry.episodeCount : undefined,
    finishedEpisodeCount: typeof entry.finishedEpisodeCount === 'number' ? entry.finishedEpisodeCount : undefined,
    episodeEmbedIds:
      entry.episodeEmbedIds && typeof entry.episodeEmbedIds === 'object'
        ? Object.fromEntries(
            Object.entries(entry.episodeEmbedIds).filter((candidate): candidate is [string, string] => {
              return typeof candidate[0] === 'string' && typeof candidate[1] === 'string';
            }),
          )
        : undefined,
    id: entry.id,
    malId: typeof entry.malId === 'string' ? entry.malId : undefined,
    posterUrl: typeof entry.posterUrl === 'string' ? entry.posterUrl : undefined,
    progressPercent: typeof entry.progressPercent === 'number' ? entry.progressPercent : undefined,
    progressSeconds: typeof entry.progressSeconds === 'number' ? entry.progressSeconds : undefined,
    provider: entry.provider === 'anilist' ? 'anilist' : entry.provider === 'anikoto' ? 'anikoto' : entry.provider === 'mangadex' ? 'mangadex' : 'tmdb',
    rating: typeof entry.rating === 'number' ? entry.rating : undefined,
    season: typeof entry.season === 'string' ? entry.season : undefined,
    synopsis: typeof entry.synopsis === 'string' ? entry.synopsis : '',
    title: entry.title,
    type: entry.type,
    voteCount: typeof entry.voteCount === 'number' ? entry.voteCount : undefined,
    watchedAt: typeof entry.watchedAt === 'number' ? entry.watchedAt : Date.now(),
    year: typeof entry.year === 'number' ? entry.year : undefined,
  };
}

function readCookie(name: string): string {
  if (!isBrowser()) return '';

  const prefix = `${name}=`;
  const cookie = document.cookie
    .split('; ')
    .find((candidate) => candidate.startsWith(prefix));

  if (!cookie) {
    return '';
  }

  try {
    return decodeURIComponent(cookie.slice(prefix.length));
  } catch {
    return '';
  }
}

function writeSessionCookie(namespace: RecentlyWatchedNamespace, entries: RecentlyWatchedEntry[]) {
  if (!isBrowser()) return;

  const keys = getNamespaceKeys(namespace);
  let cookieEntries = entries;
  let encodedValue = encodeURIComponent(JSON.stringify(cookieEntries));

  while (encodedValue.length > MAX_COOKIE_LENGTH && cookieEntries.length > 1) {
    cookieEntries = cookieEntries.slice(0, -1);
    encodedValue = encodeURIComponent(JSON.stringify(cookieEntries));
  }

  document.cookie = `${keys.recentlyWatchedCookie}=${encodedValue}; Path=/; Max-Age=${60 * 60 * 24 * 180}; SameSite=Lax`;
}

function readRawRecentlyWatched(namespace: RecentlyWatchedNamespace): string {
  if (!isBrowser()) return '';

  const keys = getNamespaceKeys(namespace);

  try {
    return localStorage.getItem(keys.recentlyWatchedStorageKey)
      || sessionStorage.getItem(keys.recentlyWatchedStorageKey)
      || readCookie(keys.recentlyWatchedCookie);
  } catch {
    return readCookie(keys.recentlyWatchedCookie);
  }
}

function parseRecentlyWatched(rawValue: string): RecentlyWatchedEntry[] {
  if (!rawValue) return [];

  try {
    const parsed = JSON.parse(rawValue) as unknown;
    if (!Array.isArray(parsed)) return [];

    return parsed
      .map(normalizeEntry)
      .filter((entry): entry is RecentlyWatchedEntry => Boolean(entry))
      .sort((a, b) => b.watchedAt - a.watchedAt)
      // Room for titles kept beyond the usual list until they are uploaded.
      .slice(0, MAX_RECENTLY_WATCHED * 2);
  } catch {
    return [];
  }
}

function getRecentlyWatchedSnapshot(namespace: RecentlyWatchedNamespace): RecentlyWatchedEntry[] {
  const rawValue = readRawRecentlyWatched(namespace);
  if (rawValue === getCachedRawValue(namespace)) {
    return getCachedEntries(namespace);
  }

  const tombstones = readRecentlyWatchedTombstones(namespace);
  const entries = applyTombstones(parseRecentlyWatched(rawValue), tombstones);
  setCachedRawValue(namespace, rawValue);
  setCachedEntries(namespace, entries);
  return entries;
}

function applyTombstones<T extends { id: string; provider: string; type: string }>(
  list: ReadonlyArray<T>,
  tombstones: ReadonlyArray<RecentlyWatchedTombstone>,
): T[] {
  if (tombstones.length === 0 || list.length === 0) return list.slice();
  return list.filter(buildTombstoneFilter(tombstones));
}

function getServerRecentlyWatchedSnapshot(): RecentlyWatchedEntry[] {
  return EMPTY_RECENTLY_WATCHED;
}

function subscribeRecentlyWatched(
  namespace: RecentlyWatchedNamespace,
  onStoreChange: () => void,
  store: 'recently-watched' | 'watched-episodes',
) {
  const keys = getNamespaceKeys(namespace);
  const storageKey = store === 'recently-watched'
    ? keys.recentlyWatchedStorageKey
    : keys.watchedEpisodesStorageKey;
  const eventName = store === 'recently-watched'
    ? keys.eventName
    : keys.watchedEpisodesEventName;
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey) {
      onStoreChange();
    }
  };

  window.addEventListener('storage', onStorage);
  window.addEventListener(eventName, onStoreChange);

  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(eventName, onStoreChange);
  };
}

function sanitizeNonNegativeNumber(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

function sanitizePercent(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function readRawWatchedEpisodes(namespace: RecentlyWatchedNamespace): string {
  if (!isBrowser()) return '';

  const keys = getNamespaceKeys(namespace);

  try {
    return localStorage.getItem(keys.watchedEpisodesStorageKey) || '';
  } catch {
    return '';
  }
}

function buildMediaStorageKey(entry: Pick<LibraryMediaEntry | MediaEntry, 'id' | 'provider' | 'type'>): string {
  return `${entry.provider}:${entry.type}:${entry.id}`;
}

function parseWatchedEpisodesMap(rawValue: string): Record<string, string[]> {
  if (!rawValue) {
    return {};
  }

  try {
    const parsed = JSON.parse(rawValue) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(parsed).map(([entryKey, watchedEpisodes]) => {
        if (!Array.isArray(watchedEpisodes)) {
          return [entryKey, []];
        }

        return [
          entryKey,
          watchedEpisodes.filter((value): value is string => typeof value === 'string'),
        ];
      }),
    );
  } catch {
    return {};
  }
}

function getWatchedEpisodesMap(namespace: RecentlyWatchedNamespace): Record<string, string[]> {
  return parseWatchedEpisodesMap(readRawWatchedEpisodes(namespace));
}

function getWatchedEpisodeSnapshot(
  entry: Pick<LibraryMediaEntry | MediaEntry, 'id' | 'provider' | 'type'> | null,
  namespace: RecentlyWatchedNamespace,
): Set<string> {
  if (!entry || !isBrowser()) {
    return EMPTY_WATCHED_EPISODES;
  }

  const rawValue = readRawWatchedEpisodes(namespace);
  if (rawValue !== getCachedWatchedEpisodesRawValue(namespace)) {
    const parsedMap = parseWatchedEpisodesMap(rawValue);
    const cachedSets = new Map<string, Set<string>>();

    Object.entries(parsedMap).forEach(([mediaKey, episodes]) => {
      cachedSets.set(mediaKey, new Set<string>(episodes));
    });

    setCachedWatchedEpisodesRawValue(namespace, rawValue);
    setCachedWatchedEpisodeSets(namespace, cachedSets);
  }

  return getCachedWatchedEpisodeSets(namespace).get(buildMediaStorageKey(entry)) ?? EMPTY_WATCHED_EPISODES;
}

function writeWatchedEpisodesMap(namespace: RecentlyWatchedNamespace, watchedEpisodesMap: Record<string, string[]>) {
  if (!isBrowser()) return;

  const keys = getNamespaceKeys(namespace);
  const rawValue = JSON.stringify(watchedEpisodesMap);

  try {
    localStorage.setItem(keys.watchedEpisodesStorageKey, rawValue);
  } catch {
    // Keep the session usable even when persistent storage is unavailable.
  }

  const cachedSets = new Map<string, Set<string>>();
  Object.entries(watchedEpisodesMap).forEach(([mediaKey, episodes]) => {
    cachedSets.set(mediaKey, new Set<string>(episodes));
  });

  setCachedWatchedEpisodesRawValue(namespace, rawValue);
  setCachedWatchedEpisodeSets(namespace, cachedSets);
}

function shouldMarkEpisodeWatched(options: TrackPlaybackOptions, previous?: RecentlyWatchedEntry): boolean {
  const canReusePreviousProgress = previous?.season === options.season && previous?.episode === options.episode;
  const progressPercent =
    sanitizePercent(options.progressPercent) ??
    (canReusePreviousProgress ? sanitizePercent(previous?.progressPercent) : undefined);
  if (typeof progressPercent === 'number' && progressPercent >= 85) {
    return true;
  }

  const durationSeconds =
    sanitizeNonNegativeNumber(options.durationSeconds) ??
    (canReusePreviousProgress ? previous?.durationSeconds : undefined);
  const progressSeconds =
    sanitizeNonNegativeNumber(options.progressSeconds) ??
    (canReusePreviousProgress ? previous?.progressSeconds : undefined);
  if (
    typeof durationSeconds === 'number' &&
    durationSeconds > 0 &&
    typeof progressSeconds === 'number' &&
    progressSeconds >= Math.max(durationSeconds * 0.85, durationSeconds - 120)
  ) {
    return true;
  }

  return false;
}

function markEpisodeWatched(
  entry: LibraryMediaEntry | MediaEntry,
  options: TrackPlaybackOptions,
  previous: RecentlyWatchedEntry | undefined,
  namespace: RecentlyWatchedNamespace,
): boolean {
  if (entry.type !== 'tv' || !options.episode || !shouldMarkEpisodeWatched(options, previous)) {
    return false;
  }

  const episodeStorageKey = buildEpisodeStorageKey(options.season, options.episode);
  if (!episodeStorageKey) {
    return false;
  }

  const watchedEpisodesMap = getWatchedEpisodesMap(namespace);
  const mediaStorageKey = buildMediaStorageKey(entry);
  const existingEpisodes = watchedEpisodesMap[mediaStorageKey] ?? [];

  if (existingEpisodes.includes(episodeStorageKey)) {
    return false;
  }

  watchedEpisodesMap[mediaStorageKey] = [...existingEpisodes, episodeStorageKey];
  writeWatchedEpisodesMap(namespace, watchedEpisodesMap);
  return true;
}

function compactEntry(
  entry: LibraryMediaEntry | MediaEntry,
  options: TrackPlaybackOptions,
  previous?: RecentlyWatchedEntry,
): RecentlyWatchedEntry {
  const canCarryProgress =
    entry.type === 'movie' || (previous?.season === options.season && previous?.episode === options.episode);

  return {
    animeFormat: entry.animeFormat,
    anilistId: entry.anilistId,
    backdropUrl: entry.backdropUrl,
    defaultLanguage: entry.defaultLanguage,
    durationSeconds:
      sanitizeNonNegativeNumber(options.durationSeconds) ??
      (canCarryProgress ? previous?.durationSeconds : undefined),
    episode: options.episode,
    episodeCount: entry.episodeCount,
    finishedEpisodeCount: entry.finishedEpisodeCount,
    episodeEmbedIds: entry.episodeEmbedIds,
    id: entry.id,
    malId: entry.malId,
    posterUrl: entry.posterUrl,
    progressPercent:
      sanitizePercent(options.progressPercent) ?? (canCarryProgress ? previous?.progressPercent : undefined),
    progressSeconds:
      sanitizeNonNegativeNumber(options.progressSeconds) ??
      (canCarryProgress ? previous?.progressSeconds : undefined),
    provider: entry.provider,
    rating: entry.rating,
    season: options.season,
    synopsis: entry.synopsis.slice(0, 180),
    title: entry.title,
    type: entry.type,
    voteCount: entry.voteCount,
    watchedAt: Date.now(),
    year: entry.year,
  };
}

export function trackRecentlyWatched(
  entry: LibraryMediaEntry | MediaEntry,
  options: TrackPlaybackOptions = {},
  namespace: RecentlyWatchedNamespace = 'papiflix',
  syncToServer = false,
) {
  if (!isBrowser()) return;

  const keys = getNamespaceKeys(namespace);
  const previousEntries = getRecentlyWatchedSnapshot(namespace);
  const previousEntry = previousEntries.find((candidate) => {
    return candidate.type === entry.type && candidate.id === entry.id && candidate.provider === entry.provider;
  });
  const nextEntry = compactEntry(entry, options, previousEntry);
  const nextEntries = [
    nextEntry,
    ...previousEntries.filter((candidate) => {
      return (
        candidate.type !== nextEntry.type ||
        candidate.id !== nextEntry.id ||
        candidate.provider !== nextEntry.provider
      );
    }),
  ].slice(0, MAX_RECENTLY_WATCHED);

  const rawValue = JSON.stringify(nextEntries);
  try {
    localStorage.setItem(keys.recentlyWatchedStorageKey, rawValue);
  } catch {
    // Browser storage can be full in dev/PWA sessions; keep the in-memory snapshot usable.
  }
  writeSessionCookie(namespace, nextEntries);
  const watchedEpisodesChanged = markEpisodeWatched(entry, options, previousEntry, namespace);
  setCachedRawValue(namespace, rawValue);
  setCachedEntries(namespace, nextEntries);
  window.dispatchEvent(new Event(keys.eventName));
  if (watchedEpisodesChanged) {
    window.dispatchEvent(new Event(keys.watchedEpisodesEventName));
  }

  if (!syncToServer) {
    return;
  }

  queueWatchWrite(nextEntry, namespace);
}

export function clearAccountWatchHistory() {
  if (!isBrowser()) return;
  clearLibrarySnapshot();
  try {
    localStorage.removeItem(HISTORY_OWNER_KEY);
  } catch {
    // The history itself is cleared below.
  }
  for (const namespace of ['papiflix', 'papianime', 'papimanga'] as const) {
    const keys = getNamespaceKeys(namespace);
    try {
      localStorage.removeItem(keys.recentlyWatchedStorageKey);
      sessionStorage.removeItem(keys.recentlyWatchedStorageKey);
      localStorage.removeItem(keys.watchedEpisodesStorageKey);
    } catch {
      // In-memory state and the cookie can still be cleared when storage is unavailable.
    }
    document.cookie = `${keys.recentlyWatchedCookie}=; Path=/; Max-Age=0; SameSite=Lax`;
    rawValueCache.delete(namespace);
    entryCache.delete(namespace);
    watchedEpisodesRawValueCache.delete(namespace);
    watchedEpisodesSetCache.delete(namespace);
    serverHydratedNamespace.delete(namespace);
    serverBaseline.delete(namespace);
    serverWatchedAt.delete(namespace);
    window.dispatchEvent(new Event(keys.eventName));
    window.dispatchEvent(new Event(keys.watchedEpisodesEventName));
  }
  uploadedUsers.clear();
}

function storeRecentlyWatched(namespace: RecentlyWatchedNamespace, entries: RecentlyWatchedEntry[]) {
  const rawValue = JSON.stringify(entries);
  const changed = rawValue !== readRawRecentlyWatched(namespace);
  if (!changed && rawValue === getCachedRawValue(namespace)) return;
  const keys = getNamespaceKeys(namespace);
  if (changed) {
    try {
      localStorage.setItem(keys.recentlyWatchedStorageKey, rawValue);
    } catch {
      // Storage may be full - keep in-memory cache consistent.
    }
    writeSessionCookie(namespace, entries);
  }
  setCachedRawValue(namespace, rawValue);
  setCachedEntries(namespace, entries);
  window.dispatchEvent(new Event(keys.eventName));
}

/** Applies one title watched on another device. The newest viewing wins, so a late message never moves progress back. */
export function applyRemoteHistoryEntry(record: ServerWatchHistoryEntry, namespace: RecentlyWatchedNamespace) {
  const entry = serverEntryToClient(record);
  // Before the first sync finishes there may be local titles still to upload; that sync brings this entry anyway.
  if (!entry || !isBrowser() || !serverBaseline.has(namespace)) return;
  const serverEntries = applyTombstones([entry], readRecentlyWatchedTombstones(namespace));
  if (!serverEntries.length) return;
  storeRecentlyWatched(namespace, mergeRecentlyWatched({
    localEntries: getRecentlyWatchedSnapshot(namespace), preferServer: false, serverEntries,
  }));
}

export function getRecentlyWatchedEntry(
  entry: Pick<LibraryMediaEntry | MediaEntry, 'id' | 'provider' | 'type'>,
  namespace: RecentlyWatchedNamespace = 'papiflix',
) {
  if (!isBrowser()) return null;

  return (
    getRecentlyWatchedSnapshot(namespace).find((candidate) => {
      return candidate.type === entry.type && candidate.id === entry.id && candidate.provider === entry.provider;
    }) ?? null
  );
}

export function getRecentlyWatchedProgress(
  entry: Pick<LibraryMediaEntry | MediaEntry, 'id' | 'provider' | 'type'>,
  options: Pick<TrackPlaybackOptions, 'episode' | 'season'> = {},
  namespace: RecentlyWatchedNamespace = 'papiflix',
) {
  if (!isBrowser()) return null;

  const match = getRecentlyWatchedSnapshot(namespace).find((candidate) => {
    if (candidate.type !== entry.type || candidate.id !== entry.id || candidate.provider !== entry.provider) {
      return false;
    }
    if (entry.type === 'tv' && options.season && candidate.season !== options.season) return false;
    if (entry.type === 'tv' && options.episode && candidate.episode !== options.episode) return false;
    return typeof candidate.progressSeconds === 'number';
  });

  if (!match || typeof match.progressSeconds !== 'number') return null;

  return {
    durationSeconds: match.durationSeconds,
    progressPercent: match.progressPercent,
    progressSeconds: match.progressSeconds,
  };
}

export function removeRecentlyWatched(
  entry: Pick<LibraryMediaEntry, 'id' | 'provider' | 'type'>,
  namespace: RecentlyWatchedNamespace = 'papiflix',
  syncToServer = false,
) {
  if (!isBrowser()) return;

  removedAt.set(`${namespace}:${historyKey(entry)}`, Date.now());
  const keys = getNamespaceKeys(namespace);
  const nextEntries = getRecentlyWatchedSnapshot(namespace).filter((candidate) => {
    return candidate.type !== entry.type || candidate.id !== entry.id || candidate.provider !== entry.provider;
  });

  const rawValue = JSON.stringify(nextEntries);
  try {
    localStorage.setItem(keys.recentlyWatchedStorageKey, rawValue);
  } catch {
    // Browser storage can be full in dev/PWA sessions; keep the in-memory snapshot usable.
  }
  writeSessionCookie(namespace, nextEntries);
  setCachedRawValue(namespace, rawValue);
  setCachedEntries(namespace, nextEntries);
  window.dispatchEvent(new Event(keys.eventName));

  if (!syncToServer) {
    return;
  }

  // Always record a tombstone so a network failure or signed-out state
  // doesn't quietly resurrect the entry on the next server fetch.
  addRecentlyWatchedTombstone(entry, namespace);

  fetch('/api/watch-history/delete', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mediaId: entry.id,
      mediaProvider: entry.provider,
      mediaType: entry.type,
    }),
  })
    .then((response) => {
      if (response.ok) {
        clearRecentlyWatchedTombstone(entry, namespace);
      }
    })
    .catch(() => {
      // Tombstone remains so the next sync attempt re-tries the delete.
    });
}

export function useRecentlyWatched(namespace: RecentlyWatchedNamespace = 'papiflix') {
  return useSyncExternalStore(
    (onStoreChange) => subscribeRecentlyWatched(namespace, onStoreChange, 'recently-watched'),
    () => getRecentlyWatchedSnapshot(namespace),
    getServerRecentlyWatchedSnapshot,
  );
}

export function useWatchedEpisodes(
  entry: Pick<LibraryMediaEntry | MediaEntry, 'id' | 'provider' | 'type'> | null,
  namespace: RecentlyWatchedNamespace = 'papiflix',
) {
  return useSyncExternalStore(
    (onStoreChange) => subscribeRecentlyWatched(namespace, onStoreChange, 'watched-episodes'),
    () => getWatchedEpisodeSnapshot(entry, namespace),
    () => EMPTY_WATCHED_EPISODES,
  );
}

export function useWatchHistorySync(namespace: RecentlyWatchedNamespace = 'papiflix', options: { pollIntervalMs?: number } = {}) {
  const { data: session } = useSession();
  const userId = session?.user?.id ?? null;
  const fetchKey = userId ? `${userId}:${namespace}` : null;
  const fetchedRef = useRef<string | null>(null);
  const lastSyncedRef = useRef<number>(0);
  const inFlightRef = useRef<string | null>(null);
  const initializingRef = useRef<string | null>(null);
  const [initialSync, setInitialSync] = useState<{ key: string | null; error: boolean }>({ key: null, error: false });

  const pushLocalToServer = useCallback(async () => {
    if (!userId || !isBrowser()) return;
    try {
      await pushNamespaceToServer(namespace);
    } catch {
      // Network blip - non-critical.
    }
  }, [namespace, userId]);

  const flushTombstones = useCallback(async () => {
    if (!userId || !isBrowser()) return;
    const tombstones = readRecentlyWatchedTombstones(namespace);
    if (tombstones.length === 0) return;

    let remaining = tombstones.length;
    await Promise.all(
      tombstones.map(async (tomb) => {
        try {
          const response = await fetch('/api/watch-history/delete', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(8_000),
            body: JSON.stringify({
              mediaId: tomb.id,
              mediaProvider: tomb.provider,
              mediaType: tomb.type,
            }),
          });
          if (response.ok) {
            clearRecentlyWatchedTombstone(tomb, namespace);
            remaining -= 1;
          }
        } catch {
          // Leave the tombstone in place for the next retry.
        }
      }),
    );

    if (remaining !== tombstones.length) {
      // Bump the cache so consumers refetch with the now-cleared tombstones.
      setCachedRawValue(namespace, '');
      const keys = getNamespaceKeys(namespace);
      window.dispatchEvent(new Event(keys.eventName));
    }
  }, [namespace, userId]);

  const fetchServer = useCallback(async (force = false) => {
    if (!userId) return false;
    if (inFlightRef.current === fetchKey) return false;
    if (!force && Date.now() - lastSyncedRef.current < 5_000) return true;
    inFlightRef.current = fetchKey;
    const fetchStartedAt = Date.now();
    // A removal can reach the server while this list is on its way, which clears its tombstone.
    const pendingRemovals = readRecentlyWatchedTombstones(namespace);
    try {
      const historyResponse = await fetch(`/api/watch-history?experience=${encodeURIComponent(namespace)}&includeProgress=1`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(12_000),
      });

      if (!historyResponse.ok) {
        return false;
      }

      const historyJson = (await historyResponse.json()) as {
        entries?: ServerWatchHistoryEntry[];
        progress?: ServerWatchProgressEntry[];
      };
      if (!Array.isArray(historyJson.entries) || !Array.isArray(historyJson.progress)) return false;
      if (fetchedRef.current !== fetchKey) return false;

      const serverEntries = applyTombstones(
        (historyJson.entries ?? [])
          .map(serverEntryToClient)
          .filter((entry): entry is RecentlyWatchedEntry => Boolean(entry))
          .filter((entry) => {
            const removed = removedAt.get(`${namespace}:${historyKey(entry)}`) ?? 0;
            return removed < fetchStartedAt || entry.watchedAt > removed;
          }),
        [...pendingRemovals, ...readRecentlyWatchedTombstones(namespace)],
      );
      const baseline = serverBaseline.get(namespace);
      const serverTimes = new Map(serverEntries.map((entry) => [historyKey(entry), entry.watchedAt]));
      serverWatchedAt.set(namespace, serverTimes);
      const localEntries = getRecentlyWatchedSnapshot(namespace).filter((entry) => {
        if (baseline === undefined || serverTimes.has(historyKey(entry))) return true;
        return entry.watchedAt > baseline || isWritePending(namespace, entry);
      });
      // Until local progress is uploaded, a newer local entry must survive an older server copy untouched.
      const merged = mergeRecentlyWatched({ localEntries, preferServer: baseline !== undefined, serverEntries });
      if (baseline === undefined) {
        // The merged list is short. Titles it leaves out must stay until they have been uploaded.
        const kept = new Set(merged.map(historyKey));
        merged.push(...localEntries.filter((entry) => !kept.has(historyKey(entry)) && entry.watchedAt > (serverTimes.get(historyKey(entry)) ?? 0)));
      }

      const keys = getNamespaceKeys(namespace);
      storeRecentlyWatched(namespace, merged);

      const progressMap = watchedEpisodesFromProgress(historyJson.progress ?? []);
      const cachedSets = new Map<string, Set<string>>();
      Object.entries(parseWatchedEpisodesMap(readRawWatchedEpisodes(namespace))).forEach(([mediaKey, episodes]) => {
        const fromServer = progressMap.get(mediaKey);
        if (fromServer) {
          const mergedSet = new Set<string>([...episodes, ...fromServer]);
          cachedSets.set(mediaKey, mergedSet);
        } else {
          cachedSets.set(mediaKey, new Set<string>(episodes));
        }
      });
      progressMap.forEach((serverSet, mediaKey) => {
        if (!cachedSets.has(mediaKey)) {
          cachedSets.set(mediaKey, new Set<string>(serverSet));
        }
      });
      const watchedEpisodesMap: Record<string, string[]> = {};
      cachedSets.forEach((episodes, mediaKey) => {
        watchedEpisodesMap[mediaKey] = Array.from(episodes);
      });
      const watchedEpisodesRawValue = JSON.stringify(watchedEpisodesMap);
      const watchedEpisodesChanged = watchedEpisodesRawValue !== readRawWatchedEpisodes(namespace);
      const watchedEpisodesNeedUpdate =
        watchedEpisodesChanged || watchedEpisodesRawValue !== getCachedWatchedEpisodesRawValue(namespace);
      if (watchedEpisodesNeedUpdate) {
        writeWatchedEpisodesMap(namespace, watchedEpisodesMap);
      }

      serverHydratedNamespace.add(namespace);
      if (baseline !== undefined) serverBaseline.set(namespace, Math.max(baseline, fetchStartedAt));
      lastSyncedRef.current = Date.now();
      if (watchedEpisodesNeedUpdate) {
        window.dispatchEvent(new Event(keys.watchedEpisodesEventName));
      }
      setInitialSync((current) => current.key === fetchKey && !current.error ? current : { key: fetchKey, error: false });
      return true;
    } catch {
      // Preserve local progress when the network or database is unavailable.
      return false;
    } finally {
      if (inFlightRef.current === fetchKey) inFlightRef.current = null;
    }
  }, [fetchKey, namespace, userId]);

  const initialize = useCallback(async (quiet = false) => {
    if (!fetchKey || !userId || initializingRef.current === fetchKey) return;
    initializingRef.current = fetchKey;
    if (!quiet) setInitialSync({ key: null, error: false });
    claimLocalHistory(userId);
    const timer = window.setTimeout(() => {
      if (fetchedRef.current === fetchKey) setInitialSync({ key: fetchKey, error: true });
    }, 15_000);
    try {
      // Download first: it answers most visits by itself. Pending removals are filtered out of the list locally.
      let [ok] = await Promise.all([fetchServer(true), flushTombstones()]);
      if (fetchedRef.current !== fetchKey) return;
      setInitialSync({ key: fetchKey, error: !ok });
      if (ok) {
        const uploading = entriesToUpload(namespace).length > 0;
        await pushLocalToServer();
        if (fetchedRef.current !== fetchKey) return;
        // The server decides what to keep: it drops entries that were removed on another device.
        if (uploading) ok = await fetchServer(true);
      }
      if (fetchedRef.current !== fetchKey) return;
      // Only the visible app belongs on the startup path. Other apps sync afterward.
      if (ok && !uploadedUsers.has(userId)) {
        uploadedUsers.add(userId);
        void Promise.all(ALL_NAMESPACES.filter((name) => name !== namespace).map((name) => pushNamespaceToServer(name).catch(() => undefined)));
      }
    } finally {
      window.clearTimeout(timer);
      if (initializingRef.current === fetchKey) initializingRef.current = null;
    }
  }, [fetchKey, fetchServer, flushTombstones, namespace, pushLocalToServer, userId]);

  useEffect(() => {
    if (!fetchKey) {
      fetchedRef.current = null;
      serverHydratedNamespace.delete(namespace);
      return;
    }
    if (fetchedRef.current !== fetchKey) {
      fetchedRef.current = fetchKey;
      lastSyncedRef.current = 0;
      void initialize();
    }
  }, [fetchKey, initialize, namespace]);

  useEffect(() => {
    if (!userId || !isBrowser()) return;
    const refresh = () => {
      if (initializingRef.current) return;
      // Without a baseline the first sync never finished, so run all of it again, including the upload.
      if (serverBaseline.has(namespace)) void fetchServer();
      else void initialize(true);
    };
    const onFocus = refresh;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const intervalMs = options.pollIntervalMs ?? 0;
    let interval: ReturnType<typeof setInterval> | null = null;
    if (intervalMs > 0) {
      interval = setInterval(() => {
        if (document.visibilityState === 'visible') refresh();
      }, intervalMs);
    }
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      if (interval) clearInterval(interval);
    };
  }, [fetchServer, initialize, namespace, options.pollIntervalMs, userId]);

  return useMemo(
    () => ({
      hydrated: serverHydratedNamespace.has(namespace),
      loading: Boolean(fetchKey && initialSync.key !== fetchKey),
      error: Boolean(fetchKey && initialSync.key === fetchKey && initialSync.error),
      pushLocalToServer,
      refetch: fetchServer,
      retry: () => initialize(),
    }),
    [fetchKey, fetchServer, initialSync, initialize, namespace, pushLocalToServer],
  );
}

export function saveHomeScrollPosition(namespace: RecentlyWatchedNamespace = 'papiflix') {
  if (!isBrowser()) return;

  const keys = getNamespaceKeys(namespace);

  try {
    sessionStorage.setItem(keys.homeScrollKey, String(Math.max(0, Math.round(window.scrollY))));
  } catch {
    // Non-critical convenience state.
  }
}

export function requestHomeScrollRestore(namespace: RecentlyWatchedNamespace = 'papiflix') {
  if (!isBrowser()) return;

  const keys = getNamespaceKeys(namespace);

  try {
    sessionStorage.setItem(keys.restoreHomeScrollKey, '1');
  } catch {
    // Non-critical convenience state.
  }
}

export function restoreHomeScrollIfRequested(namespace: RecentlyWatchedNamespace = 'papiflix') {
  if (!isBrowser()) return;

  const keys = getNamespaceKeys(namespace);

  let shouldRestore = false;
  try {
    shouldRestore = sessionStorage.getItem(keys.restoreHomeScrollKey) === '1';
  } catch {
    return;
  }

  if (!shouldRestore) return;

  let scrollY = 0;
  try {
    sessionStorage.removeItem(keys.restoreHomeScrollKey);
    scrollY = Number.parseInt(sessionStorage.getItem(keys.homeScrollKey) || '0', 10);
  } catch {
    return;
  }
  if (!Number.isFinite(scrollY) || scrollY <= 0) return;

  const restore = () => window.scrollTo({ top: scrollY, left: 0, behavior: 'auto' });

  requestAnimationFrame(() => {
    restore();
    requestAnimationFrame(restore);
  });
  window.setTimeout(restore, 250);
}
