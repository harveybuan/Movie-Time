'use client';

import { useEffect, useRef } from 'react';
import { useSession } from 'next-auth/react';

import { announceLibraryChange } from '@/lib/hooks/use-bookmarks';
import { applyRemoteHistoryEntry, removeRecentlyWatched, type RecentlyWatchedNamespace, type ServerWatchHistoryEntry } from '@/lib/hooks/use-recently-watched';
import type { LibraryMediaEntry } from '@/lib/media/types';

import { LIBRARY_EVENT, libraryChannelName, type LibraryEvent } from './library-events';

const NAMESPACES: readonly RecentlyWatchedNamespace[] = ['papiflix', 'papianime', 'papimanga'];
/** The page itself comes first; live updates connect once it has settled. */
const CONNECT_DELAY_MS = 2_000;

function applyLibraryEvent(userId: string, event: LibraryEvent) {
  if (event.kind === 'watched') {
    const namespace = NAMESPACES.find((name) => name === event.experience);
    if (namespace) applyRemoteHistoryEntry(event.entry as unknown as ServerWatchHistoryEntry, namespace);
  } else if (event.kind === 'removed') {
    const entry = { id: event.id, provider: event.provider, type: event.type } as Pick<LibraryMediaEntry, 'id' | 'provider' | 'type'>;
    for (const namespace of NAMESPACES) removeRecentlyWatched(entry, namespace, false);
  } else {
    announceLibraryChange(userId);
  }
}

/**
 * Applies library changes made in the account's other tabs and devices as they happen. Ably is downloaded only for
 * signed-in viewers and connected only while the tab is visible. Without it, the regular refreshes still apply.
 */
export function useLibraryEvents(onEvent?: (event: LibraryEvent) => void) {
  const { data: session } = useSession();
  const userId = session?.user?.id;
  const onEventRef = useRef(onEvent);
  useEffect(() => { onEventRef.current = onEvent; }, [onEvent]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    let disconnect: (() => void) | null = null;

    const timer = window.setTimeout(() => {
      void (async () => {
        const { Realtime } = await import('ably');
        if (cancelled) return;
        const client = new Realtime({
          authCallback: (_params, callback) => {
            fetch('/api/realtime/token', { cache: 'no-store' }).then(async (response) => {
              if (response.ok) callback(null, await response.json());
              // 403 tells Ably to stop retrying: live updates are off, or this session has ended.
              else callback({ code: 40300, message: 'Live updates are unavailable.', name: 'TokenError', statusCode: 403 }, null);
            }).catch(() => callback('Live updates could not connect.', null));
          },
          autoConnect: document.visibilityState === 'visible',
          closeOnUnload: true,
        });
        const channel = client.channels.get(libraryChannelName(userId));
        const attach = () => void channel.attach().catch(() => undefined);
        const onVisibility = () => {
          if (document.visibilityState !== 'visible') client.close();
          else if (client.connection.state !== 'failed') {
            client.connect();
            attach();
          }
        };
        document.addEventListener('visibilitychange', onVisibility);
        disconnect = () => {
          document.removeEventListener('visibilitychange', onVisibility);
          client.close();
        };
        await channel.subscribe(LIBRARY_EVENT, (message) => {
          if (cancelled) return;
          const event = message.data as LibraryEvent;
          applyLibraryEvent(userId, event);
          onEventRef.current?.(event);
        });
      })().catch(() => undefined);
    }, CONNECT_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      disconnect?.();
    };
  }, [userId]);
}
