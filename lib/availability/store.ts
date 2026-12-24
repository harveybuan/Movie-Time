import 'server-only';

import { readRecord, saveRecord, type AppRecord } from '@/lib/db/records';

import { ANILIST_BATCH_SIZE, fetchAnilistOffers, fetchTmdbOffers, type OffersByCountry } from './sources';
import type { TitleRef } from './types';

const RECORD_TYPE = 'titleAvailability';
const HOUR_MS = 60 * 60 * 1000;
/** Services add and drop titles daily. */
export const REFRESH_AFTER_MS = 24 * HOUR_MS;
/** The job covers the main catalogue. Titles found only by searching are checked again when someone sees them. */
const EXPIRES_AFTER_MS = 3 * REFRESH_AFTER_MS;
const MEMORY_MS = 10 * 60 * 1000;
const MAX_IN_MEMORY = 3_000;
const DB_CONCURRENCY = 40;
const TMDB_CONCURRENCY = 10;

interface Checked {
  checkedAt: number;
  offers: OffersByCountry;
}

const memory = new Map<string, Checked & { readAt: number }>();

function remember(key: string, value: Checked) {
  if (memory.size >= MAX_IN_MEMORY) memory.clear();
  memory.set(key, { ...value, readAt: Date.now() });
}

async function eachWithLimit<T>(items: T[], limit: number, run: (item: T) => Promise<void>) {
  const queue = items.values();
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (const item of queue) await run(item);
  }));
}

async function readChecked(titles: TitleRef[]): Promise<Map<string, Checked>> {
  const found = new Map<string, Checked>();
  await eachWithLimit(titles, DB_CONCURRENCY, async (title) => {
    const cached = memory.get(title.key);
    if (cached && Date.now() - cached.readAt < MEMORY_MS) {
      found.set(title.key, cached);
      return;
    }
    // Without the database, titles are still checked at their source.
    const record = await readRecord<AppRecord & { checkedAt: string; offers: OffersByCountry }>(RECORD_TYPE, title.key, { mediaProvider: title.provider })
      .catch(() => null);
    if (!record) return;
    const value = { checkedAt: Date.parse(record.checkedAt), offers: record.offers };
    remember(title.key, value);
    found.set(title.key, value);
  });
  return found;
}

async function check(titles: TitleRef[], deadline: number): Promise<Map<string, Checked>> {
  const checked = new Map<string, Checked>();
  const save = async (title: TitleRef, offers: OffersByCountry) => {
    const checkedAt = Date.now();
    checked.set(title.key, { checkedAt, offers });
    remember(title.key, { checkedAt, offers });
    await saveRecord(RECORD_TYPE, title.key, { checkedAt: new Date(checkedAt).toISOString(), mediaProvider: title.provider, offers })
      .catch(() => undefined);
  };

  const anime = titles.filter((title) => title.provider === 'anilist');
  const checkAnime = async () => {
    for (let index = 0; index < anime.length && Date.now() < deadline; index += ANILIST_BATCH_SIZE) {
      const batch = anime.slice(index, index + ANILIST_BATCH_SIZE);
      const offers = await fetchAnilistOffers(batch).catch(() => null);
      if (!offers) return;
      await eachWithLimit(batch, DB_CONCURRENCY, async (title) => {
        const found = offers.get(title.key);
        if (found) await save(title, found);
      });
    }
  };

  await Promise.all([
    checkAnime(),
    eachWithLimit(titles.filter((title) => title.provider === 'tmdb'), TMDB_CONCURRENCY, async (title) => {
      if (Date.now() >= deadline) return;
      const offers = await fetchTmdbOffers(title);
      if (offers) await save(title, offers);
    }),
  ]);
  return checked;
}

/** Saved results, with a live check for titles that have none or an expired one. If that fails, the old result stands. */
export async function getAvailability(titles: TitleRef[], timeoutMs: number) {
  const known = await readChecked(titles);
  const due = titles.filter((title) => Date.now() - (known.get(title.key)?.checkedAt ?? 0) >= EXPIRES_AFTER_MS);
  const fresh = due.length ? await check(due, Date.now() + timeoutMs) : new Map<string, Checked>();
  return new Map([...known, ...fresh]);
}

/** Checks every title that has no result from the last day. */
export async function refreshAvailability(titles: TitleRef[], timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  const known = await readChecked(titles);
  // Never-checked titles first, then the oldest results, so an interrupted run always makes progress.
  const due = titles
    .filter((title) => Date.now() - (known.get(title.key)?.checkedAt ?? 0) >= REFRESH_AFTER_MS)
    .sort((a, b) => (known.get(a.key)?.checkedAt ?? 0) - (known.get(b.key)?.checkedAt ?? 0));
  const checked = await check(due, deadline);
  return { checked: checked.size, due: due.length, titles: titles.length };
}
