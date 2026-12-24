'use client';

import { useCallback } from 'react';
import { ExternalLink, Info } from 'lucide-react';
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

/** The main action for a title: its best official offer, or its details while that is unknown or when there is none. */
export function OfficialWatchButton({ className, entry, onDetails }: {
  className: string;
  entry: LibraryMediaEntry;
  onDetails: (entry: LibraryMediaEntry) => void;
}) {
  const { offers } = useWatchOffers(entry);
  const record = useRecordWatch(entry);
  const offer = offers?.[0];
  if (!offer) {
    return <button type="button" onClick={() => onDetails(entry)} aria-label={`Where to watch ${entry.title}`} className={className}><Info className="h-4 w-4 shrink-0" />Where to watch</button>;
  }
  return (
    <a href={offer.url} target="_blank" rel="noopener noreferrer" onClick={record} aria-label={`${VERBS[offer.kind]} ${offer.name}: ${entry.title} (opens in a new tab)`} className={className}>
      <ExternalLink className="h-4 w-4 shrink-0" /><span className="truncate">{VERBS[offer.kind]} {offer.name}</span>
    </a>
  );
}

function countryName(code: string) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function WatchOptions({ entry }: { entry: LibraryMediaEntry }) {
  const { country, offers } = useWatchOffers(entry);
  const record = useRecordWatch(entry);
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
    <section id="where-to-watch" aria-label="Where to watch">
      <h3 className="mb-3 text-base font-bold">Where to watch{place}</h3>
      {offers === undefined ? <p role="status" className="text-sm text-zinc-400">Official options for this title haven’t been confirmed yet.</p>
        : offers.length === 0 ? <p className="text-sm text-zinc-400">No official streaming service offers this title{isAnime ? ' yet' : ' in your country'}. You can still watch its trailers below.</p>
        : <div className="space-y-3">{GROUPS.map(([kind, label]) => row(kind, label, offers.filter((offer) => offer.kind === kind)))}</div>}
      {offers?.length ? <p className="mt-3 text-xs text-zinc-500">{isAnime ? 'Links from AniList. Availability can vary by country.' : <>Availability by <a href="https://www.justwatch.com" target="_blank" rel="noopener noreferrer" className="underline hover:text-white">JustWatch</a>, provided by TMDB. Links open the title’s page on TMDB.</>}</p> : null}
    </section>
  );
}
