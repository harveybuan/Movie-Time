import { NextResponse } from 'next/server';

import { browseAnimeForPlayer } from '@/lib/anime/player-config';
import { withApiErrors } from '@/lib/api/with-api-errors';
import { refreshAvailability } from '@/lib/availability/store';
import { availabilityKey, parseAvailabilityKey, type TitleRef } from '@/lib/availability/types';
import { isScheduledRequest } from '@/lib/cron-auth';
import type { LibraryMediaEntry } from '@/lib/media/types';
import { getTmdbLibrarySections } from '@/lib/tmdb/client';
import { getGenreDefinitions, getGenreTitles } from '@/lib/tmdb/genres';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const CHECK_TIMEOUT_MS = 40_000;

/** Every title a visitor sees before searching or scrolling a genre: home rows, anime rows and the first genre pages. */
async function listCatalogue(): Promise<LibraryMediaEntry[]> {
  const [movies, anime, genres] = await Promise.all([
    getTmdbLibrarySections(),
    browseAnimeForPlayer('p1'),
    getGenreDefinitions()
      .then((tiles) => Promise.all(tiles.flatMap((tile) => (['movie', 'tv'] as const).map((type) => getGenreTitles(tile, type, 'popular')))))
      .catch(() => []),
  ]);
  return [
    ...(movies.ok ? movies.sections : []).flatMap((section) => section.entries),
    ...anime.sections.flatMap((section) => section.entries),
    ...genres.flatMap((page) => page.entries),
  ];
}

/** Runs every six hours (vercel.json) so visitors get official availability without waiting for a lookup. */
async function handleGET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!isScheduledRequest(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });

  const keys = new Set((await listCatalogue()).map(availabilityKey));
  const titles = [...keys].flatMap((key): TitleRef[] => {
    const title = key ? parseAvailabilityKey(key) : null;
    return title ? [title] : [];
  });
  const report = await refreshAvailability(titles, CHECK_TIMEOUT_MS);
  console.log('Official availability', JSON.stringify(report));
  return NextResponse.json({ ok: true, ...report }, { headers });
}

export const GET = withApiErrors('GET /api/cron/availability', handleGET);
