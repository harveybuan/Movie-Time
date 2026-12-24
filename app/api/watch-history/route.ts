import { NextResponse } from 'next/server';

import { auth } from '@/lib/auth';
import { MAX_WATCH_HISTORY_ENTRIES, upsertWatchHistoryWithProgress, type WatchEntry } from '@/lib/media/watch-history';
import { findRecords } from '@/lib/db/records';
import { withApiErrors } from '@/lib/api/with-api-errors';
import { publishLibraryEvent } from '@/lib/realtime/publish';

/** All the client needs to mark finished episodes; covered by idx_*_watched_episodes. */
const WATCHED_EPISODE_FIELDS = ['mediaProvider', 'mediaType', 'mediaId', 'season', 'episode', 'completed'];

async function handleGET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ entries: [] }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const experience = searchParams.get('experience');
  if (experience && !['papiflix', 'papianime', 'papimanga'].includes(experience)) {
    return NextResponse.json({ error: 'Unknown experience.' }, { status: 400 });
  }
  const filters = {
    userId: session.user.id,
    ...(experience ? { experience } : {}),
  };
  try {
    const [entries, progress] = await Promise.all([
      findRecords('watchHistory', filters, { orderBy: 'watchedAt', limit: MAX_WATCH_HISTORY_ENTRIES }),
      searchParams.get('includeProgress') === '1'
        ? findRecords('watchProgress', { ...filters, completed: true }, { fields: WATCHED_EPISODE_FIELDS })
        : Promise.resolve(undefined),
    ]);
    return NextResponse.json({ entries, ...(progress ? { progress } : {}) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'Your watch history is temporarily unavailable.' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
  }
}

async function handlePOST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    entry?: WatchEntry;
    experience?: string;
  } | null;

  const entry = body?.entry;
  const experience = body?.experience ?? entry?.experience;

  if (!entry?.id || !entry.provider || !entry.type || !experience) {
    return NextResponse.json({ error: 'Missing required fields.' }, { status: 400 });
  }

  const result = await upsertWatchHistoryWithProgress(session.user.id, entry, experience);
  if (!result) return NextResponse.json({ skipped: 'deleted' });

  publishLibraryEvent(session.user.id, { kind: 'watched', experience, entry: result.record, progress: result.progress });
  return NextResponse.json({ entry: result.record, progress: result.progress });
}

export const GET = withApiErrors('GET /api/watch-history', handleGET);
export const POST = withApiErrors('POST /api/watch-history', handlePOST);
