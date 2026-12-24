import * as Ably from 'ably';
import { after } from 'next/server';

import { readEnv } from '@/lib/env';

import { LIBRARY_EVENT, libraryChannelName, type LibraryEvent } from './library-events';

/** A playing title saves every 5 s. Other devices do not need each one, and Ably counts every message. */
const WATCHED_INTERVAL_MS = 15_000;
const MAX_TRACKED_TITLES = 1_000;
const lastWatchedEvent = new Map<string, number>();

let rest: Ably.Rest | null = null;

function isThrottled(userId: string, event: LibraryEvent): boolean {
  if (event.kind !== 'watched') return false;
  const { mediaId, mediaProvider, mediaType, season, episode } = event.entry;
  // Finishing is its own key, so the save that completes an episode is sent at once.
  const key = [userId, mediaProvider, mediaType, mediaId, season, episode, event.progress.completed].join(':');
  const now = Date.now();
  if (now - (lastWatchedEvent.get(key) ?? 0) < WATCHED_INTERVAL_MS) return true;
  if (lastWatchedEvent.size >= MAX_TRACKED_TITLES) lastWatchedEvent.clear();
  lastWatchedEvent.set(key, now);
  return false;
}

/** Best effort and sent after the response: a real-time outage never slows or fails the user's own save. */
export function publishLibraryEvent(userId: string, event: LibraryEvent): void {
  const key = readEnv('ABLY_API_KEY');
  if (!key || isThrottled(userId, event)) return;
  after(async () => {
    try {
      rest ??= new Ably.Rest({ key });
      await rest.channels.get(libraryChannelName(userId)).publish(LIBRARY_EVENT, event);
    } catch (error) {
      console.error('Library event was not sent', { error: error instanceof Error ? error.name : 'UnknownError' });
    }
  });
}
