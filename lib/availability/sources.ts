import 'server-only';

import { requestAnilist } from '@/lib/anime/anilist';
import { isTmdbFailure, requestOfficialTmdb } from '@/lib/tmdb/client';

import type { OfferKind, TitleRef, WatchOffer } from './types';

/** Offers by country code. `*` applies everywhere: AniList lists official links without saying which countries they cover. */
export type OffersByCountry = Record<string, WatchOffer[]>;

interface TmdbProvider {
  display_priority?: number;
  provider_name?: string;
}

interface TmdbCountryProviders {
  ads?: TmdbProvider[];
  buy?: TmdbProvider[];
  flatrate?: TmdbProvider[];
  free?: TmdbProvider[];
  link?: string;
  rent?: TmdbProvider[];
}

/** Order matters: the first offer is the one shown on the main button. */
const TMDB_OFFER_KINDS: ReadonlyArray<[keyof Omit<TmdbCountryProviders, 'link'>, OfferKind]> = [
  ['flatrate', 'stream'], ['free', 'free'], ['ads', 'free'], ['rent', 'rent'], ['buy', 'buy'],
];

function httpsUrl(value: string | null | undefined): string | null {
  try {
    const url = new URL(value ?? '');
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export function mapTmdbOffers(results: Record<string, TmdbCountryProviders>): OffersByCountry {
  const offers: OffersByCountry = {};
  for (const [country, providers] of Object.entries(results)) {
    const url = httpsUrl(providers.link);
    if (!url) continue;
    const seen = new Set<string>();
    const list: WatchOffer[] = [];
    for (const [field, kind] of TMDB_OFFER_KINDS) {
      const sorted = [...(providers[field] ?? [])].sort((a, b) => (a.display_priority ?? 999) - (b.display_priority ?? 999));
      for (const provider of sorted) {
        const name = provider.provider_name?.trim();
        if (!name || seen.has(`${kind}:${name}`)) continue;
        seen.add(`${kind}:${name}`);
        list.push({ kind, name, url });
      }
    }
    if (list.length) offers[country] = list;
  }
  return offers;
}

/** Null when TMDB could not answer, so a failed check is never mistaken for "not available". */
export async function fetchTmdbOffers(title: TitleRef): Promise<OffersByCountry | null> {
  const response = await requestOfficialTmdb<{ results?: Record<string, TmdbCountryProviders> }>(`/${title.type}/${title.id}/watch/providers`);
  return isTmdbFailure(response) || !response.results ? null : mapTmdbOffers(response.results);
}

/** Whether TMDB has provider data for the country at all; null when TMDB could not answer. */
export async function isCountryCovered(country: string): Promise<boolean | null> {
  const response = await requestOfficialTmdb<{ results?: Array<{ iso_3166_1: string }> }>('/watch/providers/regions');
  return isTmdbFailure(response) || !response.results ? null : response.results.some((region) => region.iso_3166_1 === country);
}

interface AnilistLink {
  isDisabled?: boolean | null;
  site?: string | null;
  type?: string | null;
  url?: string | null;
}

export function mapAnilistOffers(links: AnilistLink[]): OffersByCountry {
  const seen = new Set<string>();
  const list: WatchOffer[] = [];
  for (const link of links) {
    const name = link.site?.trim();
    const url = httpsUrl(link.url);
    if (link.type !== 'STREAMING' || link.isDisabled || !name || !url || seen.has(name)) continue;
    seen.add(name);
    list.push({ kind: 'stream', name, url });
  }
  return list.length ? { '*': list } : {};
}

export const ANILIST_BATCH_SIZE = 50;
const ANILIST_TTL_MS = 6 * 60 * 60 * 1000;
const ANILIST_LINKS_QUERY = `query ($ids: [Int]) {
  Page(perPage: ${ANILIST_BATCH_SIZE}) { media(id_in: $ids, type: ANIME) { id externalLinks { site url type isDisabled } } }
}`;

/** One request for up to 50 titles: AniList allows few requests a minute. Titles it does not return are left out. */
export async function fetchAnilistOffers(titles: TitleRef[]): Promise<Map<string, OffersByCountry>> {
  const ids = titles.map((title) => Number(title.id)).sort((a, b) => a - b);
  const data = await requestAnilist<{ Page: { media: Array<{ externalLinks?: AnilistLink[] | null; id: number }> } }>(ANILIST_LINKS_QUERY, { ids }, ANILIST_TTL_MS);
  const offers = new Map(data.Page.media.map((media) => [String(media.id), mapAnilistOffers(media.externalLinks ?? [])]));
  return new Map(titles.flatMap((title) => {
    const found = offers.get(title.id);
    return found ? [[title.key, found] as const] : [];
  }));
}
