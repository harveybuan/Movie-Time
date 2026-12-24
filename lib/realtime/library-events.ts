/** Changes to an account's library, sent to that account's other open tabs and devices. */
export type LibraryEvent =
  | { kind: 'watched'; experience: string; entry: Record<string, unknown>; progress: Record<string, unknown> }
  | { kind: 'removed'; id: string; provider: string; type: string }
  /** My List, likes or trailers changed; the receiver reloads them. */
  | { kind: 'library' };

export const LIBRARY_EVENT = 'library';

/** Subscribing needs a token that /api/realtime/token issues only to this user. */
export function libraryChannelName(userId: string): string {
  return `library:${userId}`;
}
