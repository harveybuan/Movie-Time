'use client';

import { useCallback } from 'react';
import { ExternalLink } from 'lucide-react';
import { useSession } from 'next-auth/react';

import type { OfferKind, WatchOffer } from '@/lib/availability/types';
import { useWatchOffers } from '@/lib/availability/use-availability';
import { getRecentlyWatchedEntry, trackRecentlyWatched } from '@/lib/hooks/use-recently-watched';
import type { LibraryMediaEntry } from '@/lib/media/types';

const VERBS: Record<OfferKind, string> = { buy: 'Buy on', free: 'Watch free on', rent: 'Rent on', stream: 'Watch on' };
const GROUPS: ReadonlyArray<[OfferKind, string]> = [['stream', 'Stream'], ['free', 'Free'], ['rent', 'Rent'], ['buy', 'Buy']];

/** Opening an official service counts as watching, so the title appears in the viewer's history. */
function useRecordWatch(entry: LibraryMediaEntry) {
  const { data: session } = useSession();
  const signedIn = Boolean(session?.user?.id);
  return useCallback(() => {
    const namespace = entry.provider === 'tmdb' ? 'papiflix' : 'papianime';
    const previous = getRecentlyWatchedEntry(entry, namespace);
    trackRecentlyWatched(entry, { episode: previous?.episode, season: previous?.season }, namespace, signedIn);
  }, [entry, signedIn]);
}

function countryName(code: string) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Extra links below the Play button; nothing is shown for a title without any. */
export function WatchOptions({ entry }: { entry: LibraryMediaEntry }) {
  const { country, offers } = useWatchOffers(entry);
  const record = useRecordWatch(entry);
  if (!offers?.length) return null;

  const isAnime = entry.provider !== 'tmdb';
  const place = !isAnime && country ? ` (${countryName(country)})` : '';
  const row = (kind: OfferKind, label: string, list: WatchOffer[]) => list.length ? (
    <div key={kind} className="flex flex-wrap items-center gap-2">
      <span className="w-14 shrink-0 text-xs font-semibold text-zinc-400">{label}</span>
      {list.map((offer) => (
        <a key={offer.name} href={offer.url} target="_blank" rel="noopener noreferrer" onClick={record} aria-label={`${VERBS[kind]} ${offer.name} (opens in a new tab)`}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-white/20 px-4 text-sm font-semibold text-white transition hover:border-white/60 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">
          {offer.name}<ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
        </a>
      ))}
    </div>
  ) : null;

  return (
    <section aria-label="Official streaming services">
      <h3 className="mb-3 text-base font-bold">Also on official services{place}</h3>
      <div className="space-y-3">{GROUPS.map(([kind, label]) => row(kind, label, offers.filter((offer) => offer.kind === kind)))}</div>
      <p className="mt-3 text-xs text-zinc-500">{isAnime ? 'Links from AniList. Availability can vary by country.' : <>Availability by <a href="https://www.justwatch.com" target="_blank" rel="noopener noreferrer" className="underline hover:text-white">JustWatch</a>, provided by TMDB. Links open the title’s page on TMDB.</>}</p>
    </section>
  );
}
