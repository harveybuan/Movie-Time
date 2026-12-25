'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { BookOpen, ChevronDown, ChevronLeft, ChevronRight, Play, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

import { useDialogFocus } from '@/lib/hooks/use-dialog-focus';
import type { RecentlyWatchedEntry } from '@/lib/hooks/use-recently-watched';
import type { MediaExperienceConfig } from '@/lib/media/experience';
import { buildWatchHref, buildWatchSlug } from '@/lib/media/routes';
import { rememberPlaybackReturn } from '@/lib/media/playback-return';
import {
  getMediaKindLabel,
  isMangaProvider,
  type AnimePlaylistItem,
  type LibraryMediaEntry,
  type MediaCastMember,
  type MediaDetailsPayload,
  type MediaTrailer,
  type PlaybackLanguage,
} from '@/lib/media/types';
import type { AuthPromptReason } from '@/lib/media/user-actions';
import { BookmarkButton } from './bookmark-button';
import { LikeButton } from './like-button';
import { TrailerPlayer } from './trailer-player';
import { MediaComments } from './media-comments';
import { WatchOptions } from './official-watch';

interface MediaDetailsModalProps {
  entry: LibraryMediaEntry | null;
  experience: MediaExperienceConfig;
  onClose: () => void;
  onSelectEntry: (entry: LibraryMediaEntry) => void;
  onSignInRequired?: (reason: AuthPromptReason) => void;
  preferredAnimeLanguage?: PlaybackLanguage;
  recentlyWatched?: RecentlyWatchedEntry[];
}

interface DetailsResponse {
  data?: MediaDetailsPayload;
  error?: string;
  requestedKey?: string;
}

interface ResumeMediaEntry extends LibraryMediaEntry {
  episode?: string;
  progressSeconds?: number;
  season?: string;
}

interface DetailsErrorState {
  key: string;
  message: string;
}

interface CachedMediaDetails {
  data: MediaDetailsPayload;
  requestedKey: string;
  savedAt: number;
}

const DETAILS_CACHE_STORAGE_KEY = 'papiflix-media-details-cache-v1';
const DETAILS_CACHE_MAX_ENTRIES = 12;
const DETAILS_CACHE_FRESH_MS = 60 * 60 * 1000;
const DETAILS_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const mediaDetailsCache = new Map<string, CachedMediaDetails>();
let mediaDetailsCacheLoaded = false;

function getDetailsCacheKey(experienceId: string, requestKey: string): string {
  return `${experienceId}:${requestKey}`;
}

function isCachedMediaDetails(value: unknown): value is { key: string; cached: CachedMediaDetails } {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<{ key: unknown; cached: Partial<CachedMediaDetails> }>;
  const cached = record.cached;
  return Boolean(
    typeof record.key === 'string' &&
      cached &&
      typeof cached.savedAt === 'number' &&
      Number.isFinite(cached.savedAt) &&
      typeof cached.requestedKey === 'string' &&
      cached.data &&
      typeof cached.data === 'object' &&
      cached.data.entry &&
      typeof cached.data.entry === 'object' &&
      Array.isArray(cached.data.cast) &&
      Array.isArray(cached.data.recommendations) &&
      Array.isArray(cached.data.trailers),
  );
}

function loadMediaDetailsCache() {
  if (mediaDetailsCacheLoaded || typeof window === 'undefined') return;
  mediaDetailsCacheLoaded = true;

  try {
    const parsed = JSON.parse(sessionStorage.getItem(DETAILS_CACHE_STORAGE_KEY) || '[]') as unknown;
    if (!Array.isArray(parsed)) return;

    parsed
      .filter(isCachedMediaDetails)
      .filter(({ cached }) => Date.now() - cached.savedAt <= DETAILS_CACHE_MAX_AGE_MS)
      .sort((a, b) => b.cached.savedAt - a.cached.savedAt)
      .slice(0, DETAILS_CACHE_MAX_ENTRIES)
      .forEach(({ key, cached }) => mediaDetailsCache.set(key, cached));
  } catch {
    // Keep the details modal usable when browser storage is unavailable.
  }
}

function getCachedMediaDetails(key: string): CachedMediaDetails | null {
  loadMediaDetailsCache();
  return mediaDetailsCache.get(key) ?? null;
}

function cacheMediaDetails(key: string, value: CachedMediaDetails) {
  loadMediaDetailsCache();
  mediaDetailsCache.set(key, value);

  const entries = Array.from(mediaDetailsCache.entries())
    .sort((a, b) => b[1].savedAt - a[1].savedAt)
    .slice(0, DETAILS_CACHE_MAX_ENTRIES);
  mediaDetailsCache.clear();
  entries.forEach(([entryKey, cached]) => mediaDetailsCache.set(entryKey, cached));

  try {
    sessionStorage.setItem(
      DETAILS_CACHE_STORAGE_KEY,
      JSON.stringify(Array.from(mediaDetailsCache.entries(), ([entryKey, cached]) => ({ key: entryKey, cached }))),
    );
  } catch {
    // Keep the in-memory cache even if session storage is full or disabled.
  }
}

function CastList({ cast, isLoading, personBasePath }: { cast: MediaCastMember[]; isLoading: boolean; personBasePath?: string }) {
  const [failedProfiles, setFailedProfiles] = useState<Set<string>>(new Set());

  if (isLoading) {
    return <p className="text-sm text-zinc-400">Loading cast...</p>;
  }

  if (cast.length === 0) {
    return <p className="text-sm text-zinc-400">Cast details unavailable.</p>;
  }

  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 lg:grid-cols-5">
      {cast.map((member) => {
        const href = personBasePath && member.id ? `${personBasePath}/${member.id}` : null;
        const Wrapper = href ? Link : 'div';
        return (
        <Wrapper
          key={`${member.id ?? member.name}-${member.character ?? 'cast'}`}
          href={href ?? ''}
          title={href ? `See all titles with ${member.name}` : undefined}
          className={`group min-w-0 rounded-md ${href ? 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white' : ''}`}
        >
          <div className={`relative mb-2 aspect-[2/3] overflow-hidden rounded-md bg-zinc-900 ${href ? 'ring-white/70 transition group-hover:ring-2' : ''}`}>
            {member.profileUrl && !failedProfiles.has(member.profileUrl) ? (
              <Image
                src={member.profileUrl}
                alt={member.name}
                fill
                sizes="120px"
                className="object-cover"
                onError={() =>
                  setFailedProfiles((prev) => {
                    const next = new Set(prev);
                    next.add(member.profileUrl!);
                    return next;
                  })
                }
              />
            ) : (
              <div className="flex h-full items-center justify-center px-2 text-center text-xs font-semibold text-zinc-400">
                {member.name}
              </div>
            )}
          </div>
          <p className={`line-clamp-1 text-xs font-semibold text-white ${href ? 'group-hover:underline' : ''}`}>{member.name}</p>
          {member.character ? <p className="line-clamp-1 text-[11px] text-zinc-400">{member.character}</p> : null}
        </Wrapper>
        );
      })}
    </div>
  );
}

function findResumeEntry(entry: LibraryMediaEntry | null, recentlyWatched: RecentlyWatchedEntry[] | undefined) {
  if (!entry) {
    return null;
  }

  return (
    recentlyWatched?.find((candidate) => {
      return candidate.type === entry.type && candidate.id === entry.id && candidate.provider === entry.provider;
    }) ?? null
  );
}

const TRAILERS_COLLAPSED_COUNT = 3;
const TRAILER_PEEK_PX = 72;

function TrailerList({
  isLoading,
  onSelectTrailer,
  trailers,
}: {
  isLoading: boolean;
  onSelectTrailer: (trailer: MediaTrailer) => void;
  trailers: MediaTrailer[];
}) {
  const [failedThumbnails, setFailedThumbnails] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState(false);
  const [collapsedHeight, setCollapsedHeight] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const trailerCount = trailers.length;

  useEffect(() => {
    const list = listRef.current;
    if (!list || trailerCount <= TRAILERS_COLLAPSED_COUNT) return;
    const measure = () => {
      const firstHidden = list.children[TRAILERS_COLLAPSED_COUNT] as HTMLElement | undefined;
      if (firstHidden) setCollapsedHeight(firstHidden.offsetTop + TRAILER_PEEK_PX);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [trailerCount, isLoading]);

  if (isLoading) {
    return <p className="text-sm text-zinc-400">Loading trailers...</p>;
  }

  if (trailers.length === 0) {
    return <p className="text-sm text-zinc-400">Trailers unavailable.</p>;
  }

  const collapsible = trailers.length > TRAILERS_COLLAPSED_COUNT;
  const collapsed = collapsible && !expanded;

  return (
    <div>
    <div className="relative">
    <div
      id="trailer-list"
      ref={listRef}
      className={`grid gap-4 sm:grid-cols-2 lg:grid-cols-3 ${collapsed ? 'overflow-hidden' : ''}`}
      style={collapsed && collapsedHeight ? { maxHeight: collapsedHeight } : undefined}
    >
      {trailers.map((trailer, index) => (
        <button
          key={`${trailer.youtubeId ?? trailer.url}-${trailer.title}`}
          type="button"
          tabIndex={collapsed && index >= TRAILERS_COLLAPSED_COUNT ? -1 : undefined}
          onClick={() => onSelectTrailer(trailer)}
          className="group block overflow-hidden rounded-lg border border-white/10 bg-white/[0.035] transition hover:-translate-y-0.5 hover:border-white/15 hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-netflix-red"
        >
          <div className="relative aspect-video bg-zinc-900">
            {trailer.thumbnailUrl && !failedThumbnails.has(trailer.thumbnailUrl) ? (
              <Image
                src={trailer.thumbnailUrl}
                alt={trailer.title}
                fill
                sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 320px"
                className="object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                onError={() =>
                  setFailedThumbnails((prev) => {
                    const next = new Set(prev);
                    next.add(trailer.thumbnailUrl!);
                    return next;
                  })
                }
              />
            ) : (
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_rgba(229,9,20,0.35),_transparent_55%),linear-gradient(180deg,_rgba(255,255,255,0.08),_rgba(255,255,255,0.02))]" />
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 flex items-center gap-3 p-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-black shadow-lg">
                <Play className="h-4 w-4 fill-current" />
              </span>
              <div className="min-w-0">
                <p className="line-clamp-2 text-sm font-semibold text-white">{trailer.title}</p>
                <p className="mt-1 text-[11px] uppercase tracking-[0.18em] text-zinc-300">YouTube</p>
              </div>
            </div>
          </div>
        </button>
      ))}
    </div>
    {collapsed ? (
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#111] via-[#111]/85 to-transparent" />
    ) : null}
    </div>
    {collapsible ? (
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls="trailer-list"
        onClick={() => setExpanded((value) => !value)}
        className="mx-auto mt-3 flex items-center gap-1.5 rounded-full border border-white/20 px-4 py-1.5 text-sm font-semibold text-white transition hover:border-white/50 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
      >
        {expanded ? 'Show less' : `Show ${trailers.length - TRAILERS_COLLAPSED_COUNT} more`}
        <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>
    ) : null}
    </div>
  );
}

function FittedCardTitle({ title, height = 40, maxSize = 12 }: { title: string; height?: number; maxSize?: number }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLParagraphElement>(null);
  const [fitted, setFitted] = useState({ fontSize: maxSize, height });

  useLayoutEffect(() => {
    const container = containerRef.current;
    const text = textRef.current;
    if (!container || !text) return;

    const fit = () => {
      let fontSize = maxSize;
      text.style.fontSize = `${fontSize}px`;
      while (text.scrollHeight > height && fontSize > 9) {
        fontSize -= 0.5;
        text.style.fontSize = `${fontSize}px`;
      }
      setFitted({ fontSize, height: Math.max(height, text.scrollHeight) });
    };

    const observer = new ResizeObserver(fit);
    observer.observe(container);
    fit();
    return () => observer.disconnect();
  }, [height, maxSize, title]);

  return (
    <div ref={containerRef} className="mt-1 min-w-0" style={{ height: fitted.height }}>
      <p ref={textRef} className="break-words font-semibold leading-[1.25] text-white" style={{ fontSize: fitted.fontSize }}>
        {title}
      </p>
    </div>
  );
}

// React's onWheel listener is passive, so preventDefault() there is ignored and the dialog scrolls with the row.
// Map mostly-vertical wheel input onto the row only while it can still move that way; otherwise the dialog scrolls.
function useVerticalWheelScrollsRow(rowRef: RefObject<HTMLDivElement | null>, rowMounted: boolean) {
  useEffect(() => {
    const row = rowRef.current;
    if (!rowMounted || !row) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? event.deltaY * 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * row.clientWidth : event.deltaY;
      const canScroll = delta < 0 ? row.scrollLeft > 1 : row.scrollLeft < row.scrollWidth - row.clientWidth - 1;
      if (!canScroll) return;
      event.preventDefault();
      row.scrollLeft += delta;
    };
    row.addEventListener('wheel', onWheel, { passive: false });
    return () => row.removeEventListener('wheel', onWheel);
  }, [rowMounted, rowRef]);
}

function RecommendationCarousel({
  entries,
  isLoading,
  onSelectEntry,
  title,
}: {
  entries: LibraryMediaEntry[];
  isLoading: boolean;
  onSelectEntry: (entry: LibraryMediaEntry) => void;
  title: string;
}) {
  const rowRef = useRef<HTMLDivElement>(null);

  const scroll = useCallback((dir: 'left' | 'right') => {
    const el = rowRef.current;
    if (!el) return;
    el.scrollBy({ left: dir === 'left' ? -el.clientWidth * 0.85 : el.clientWidth * 0.85, behavior: 'smooth' });
  }, []);

  useVerticalWheelScrollsRow(rowRef, !isLoading && entries.length > 0);

  if (isLoading) {
    return <p className="text-sm text-zinc-400">Loading recommendations...</p>;
  }

  if (entries.length === 0) {
    return <p className="text-sm text-zinc-400">No recommendations available.</p>;
  }

  return (
    <div className="group/recs relative">
      <button
        type="button"
        onClick={() => scroll('left')}
        aria-label={`Scroll ${title} recommendations left`}
        className="absolute left-0 top-0 z-10 flex h-full w-10 items-center justify-center bg-gradient-to-r from-[#111] to-transparent opacity-0 transition-opacity group-hover/recs:opacity-100"
      >
        <ChevronLeft className="h-6 w-6 text-white" />
      </button>

      <div ref={rowRef} className="flex gap-3 overflow-x-auto pb-2 scrollbar-hide">
        {entries.map((item) => (
          <button
            key={`${item.provider}:${item.type}:${item.id}`}
            type="button"
            onClick={() => onSelectEntry(item)}
            className="group/item w-[clamp(7.5rem,12vw,10rem)] shrink-0 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-netflix-red"
          >
            <div className="relative aspect-[2/3] overflow-hidden rounded-md bg-zinc-900">
              {item.posterUrl ? (
                <Image
                  src={item.posterUrl}
                  alt={item.title}
                  fill
                  sizes="160px"
                  className="object-cover transition-transform duration-300 group-hover/item:scale-[1.06]"
                />
              ) : null}
            </div>
            <FittedCardTitle title={item.title} />
            {item.year ? <p className="mt-0.5 text-[11px] text-zinc-400">{item.year}</p> : null}
          </button>
        ))}
      </div>

      <button
        type="button"
        onClick={() => scroll('right')}
        aria-label={`Scroll ${title} recommendations right`}
        className="absolute right-0 top-0 z-10 flex h-full w-10 items-center justify-center bg-gradient-to-l from-[#111] to-transparent opacity-0 transition-opacity group-hover/recs:opacity-100"
      >
        <ChevronRight className="h-6 w-6 text-white" />
      </button>
    </div>
  );
}

function AnimeSeriesPlaylist({
  entries,
  currentId,
  experienceId,
  onSelectEntry,
}: {
  entries: AnimePlaylistItem[];
  currentId: string;
  experienceId: MediaExperienceConfig['id'];
  onSelectEntry: (entry: LibraryMediaEntry) => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const hoverFrameRef = useRef<number | null>(null);
  const hoverDirectionRef = useRef(0);
  const [canScroll, setCanScroll] = useState({ left: false, right: false });

  const updateScroll = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    setCanScroll({
      left: row.scrollLeft > 2,
      right: row.scrollLeft + row.clientWidth < row.scrollWidth - 2,
    });
  }, []);

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const observer = new ResizeObserver(updateScroll);
    observer.observe(row);
    const frame = requestAnimationFrame(updateScroll);
    row.addEventListener('scroll', updateScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      row.removeEventListener('scroll', updateScroll);
      observer.disconnect();
    };
  }, [entries, updateScroll]);

  const stopHoverScroll = useCallback(() => {
    hoverDirectionRef.current = 0;
    if (hoverFrameRef.current !== null) cancelAnimationFrame(hoverFrameRef.current);
    hoverFrameRef.current = null;
  }, []);

  useEffect(() => stopHoverScroll, [stopHoverScroll]);
  useVerticalWheelScrollsRow(rowRef, entries.length >= 2);

  const onPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    const row = rowRef.current;
    if (!row) return;
    const bounds = row.getBoundingClientRect();
    const edge = Math.min(72, bounds.width * 0.2);
    const offset = event.clientX - bounds.left;
    const direction = offset < edge ? -1 : offset > bounds.width - edge ? 1 : 0;
    if (direction === hoverDirectionRef.current) return;
    stopHoverScroll();
    if (!direction) return;
    hoverDirectionRef.current = direction;
    const tick = () => {
      const current = rowRef.current;
      if (!current || !hoverDirectionRef.current) return;
      const previousLeft = current.scrollLeft;
      current.scrollLeft += hoverDirectionRef.current * 5;
      if (current.scrollLeft === previousLeft) {
        stopHoverScroll();
        return;
      }
      hoverFrameRef.current = requestAnimationFrame(tick);
    };
    hoverFrameRef.current = requestAnimationFrame(tick);
  }, [stopHoverScroll]);

  const scroll = useCallback((direction: -1 | 1) => {
    const row = rowRef.current;
    if (!row) return;
    row.scrollBy({ left: direction * row.clientWidth * 0.8, behavior: 'smooth' });
  }, []);

  if (entries.length < 2) return null;

  return (
    <section aria-label="Anime series playlist">
      <h3 className="mb-1 text-lg font-bold text-white">Series playlist</h3>
      <p className="mb-4 text-sm text-zinc-400">Explore related seasons and movies.</p>
      <div className="relative" onPointerMove={onPointerMove} onPointerLeave={stopHoverScroll}>
        {canScroll.left ? (
          <button type="button" onClick={() => scroll(-1)} aria-label="Scroll series playlist left"
            className="absolute inset-y-0 left-0 z-10 flex w-11 items-center justify-center bg-gradient-to-r from-[#111] to-transparent text-white hover:text-netflix-red focus-visible:outline-2 focus-visible:outline-white">
            <ChevronLeft className="h-7 w-7" />
          </button>
        ) : null}
        <div ref={rowRef} className="flex gap-3 overflow-x-auto pb-3 scrollbar-hide">
        {entries.map(({ entry, key, label }) => {
          const isCurrent = entry.id === currentId;
          return (
            <div key={key} className={`w-40 shrink-0 overflow-hidden rounded-xl border bg-white/[0.035] sm:w-44 ${
              isCurrent ? 'border-white/70' : 'border-white/10'
            }`}>
              <button type="button" onClick={() => onSelectEntry(entry)}
                aria-label={`View ${label}: ${entry.title}`}
                className="block w-full text-left focus-visible:outline-2 focus-visible:outline-white">
                <div className="relative aspect-[2/3] bg-zinc-900">
                  {entry.posterUrl ? <Image src={entry.posterUrl} alt="" fill sizes="176px" className="object-cover" /> : null}
                  <span className="absolute bottom-2 left-2 rounded bg-black/80 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-white">
                    {label}
                  </span>
                </div>
                <div className="p-3">
                  <FittedCardTitle title={entry.title} height={42} />
                  {entry.year ? <p className="mt-1 text-[11px] text-zinc-400">{entry.year}</p> : null}
                </div>
              </button>
              <Link href={buildWatchHref(entry, { basePath: '/anime/watch' })}
                onClick={() => rememberPlaybackReturn(entry, experienceId)}
                className="mx-3 mb-3 flex items-center justify-center gap-1 rounded-md bg-white px-2 py-1.5 text-xs font-bold text-black hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-white">
                <Play className="h-3 w-3 fill-current" /> Play
              </Link>
            </div>
          );
        })}
        </div>
        {canScroll.right ? (
          <button type="button" onClick={() => scroll(1)} aria-label="Scroll series playlist right"
            className="absolute inset-y-0 right-0 z-10 flex w-11 items-center justify-center bg-gradient-to-l from-[#111] to-transparent text-white hover:text-netflix-red focus-visible:outline-2 focus-visible:outline-white">
            <ChevronRight className="h-7 w-7" />
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function MediaDetailsModal({
  entry,
  experience,
  onClose,
  onSelectEntry,
  onSignInRequired,
  preferredAnimeLanguage,
  recentlyWatched,
}: MediaDetailsModalProps) {
  const [details, setDetails] = useState<MediaDetailsPayload | null>(null);
  const [requestedDetailsKey, setRequestedDetailsKey] = useState<string | null>(null);
  const [error, setError] = useState<DetailsErrorState | null>(null);
  const [activeTrailer, setActiveTrailer] = useState<MediaTrailer | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const selectedKey = entry ? `${entry.provider}:${entry.type}:${entry.id}` : null;
  const detailsCacheKey = selectedKey ? getDetailsCacheKey(experience.id, selectedKey) : null;
  const cachedDetails = detailsCacheKey ? getCachedMediaDetails(detailsCacheKey) : null;

  useEffect(() => {
    if (!entry) return;

    const requestKey = `${entry.provider}:${entry.type}:${entry.id}`;
    const cacheKey = getDetailsCacheKey(experience.id, requestKey);
    const cached = getCachedMediaDetails(cacheKey);
    if (cached && Date.now() - cached.savedAt < DETAILS_CACHE_FRESH_MS) {
      return;
    }

    const controller = new AbortController();
    const slug = buildWatchSlug(entry.title, entry.id);
    const searchParams = new URLSearchParams({
      id: entry.id,
    });

    if (entry.provider === 'tmdb') {
      searchParams.set('type', entry.type);
    }

    void fetch(`${experience.detailsApiBasePath}/${encodeURIComponent(slug)}/details?${searchParams.toString()}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as DetailsResponse | null;
        if (controller.signal.aborted) return;
        if (!res.ok || !json?.data) {
          throw new Error(json?.error ?? 'Could not load details.');
        }

        const requestedKey = json.requestedKey ?? requestKey;
        cacheMediaDetails(cacheKey, {
          data: json.data,
          requestedKey,
          savedAt: Date.now(),
        });
        setDetails(json.data);
        setRequestedDetailsKey(requestedKey);
        setError(null);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setError({
            key: requestKey,
            message: err instanceof Error ? err.message : 'Could not load details.',
          });
        }
      });

    return () => controller.abort(new DOMException('Details request changed', 'AbortError'));
  }, [entry, experience.detailsApiBasePath, experience.id]);

  // The trailer player runs its own focus trap while it is open.
  useDialogFocus(dialogRef, { initialFocusRef: closeButtonRef, open: Boolean(entry), paused: Boolean(activeTrailer) });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!selectedKey || !dialog) return;
    // Picking a recommendation swaps the title in place: start it from the top, and recover focus if the
    // clicked card was replaced.
    dialog.scrollTo({ top: 0 });
    if (!dialog.contains(document.activeElement)) closeButtonRef.current?.focus({ preventScroll: true });
  }, [selectedKey]);

  useEffect(() => {
    if (!entry) return;

    const previousOverflow = document.body.style.overflow;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }

      if (activeTrailer) {
        setActiveTrailer(null);
        return;
      }

      if (document.querySelector('[popover="auto"]:popover-open')) return;
      onClose();
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);

    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [activeTrailer, entry, onClose]);

  const selectRecommendation = useCallback(
    (nextEntry: LibraryMediaEntry) => {
      onSelectEntry(nextEntry);
    },
    [onSelectEntry],
  );

  const openTrailer = useCallback((trailer: MediaTrailer) => {
    setActiveTrailer(trailer);
  }, []);

  const closeTrailer = useCallback(() => {
    setActiveTrailer(null);
  }, []);

  const detailsKey = details ? `${details.entry.provider}:${details.entry.type}:${details.entry.id}` : null;
  const activeDetails = details && (selectedKey === detailsKey || selectedKey === requestedDetailsKey)
    ? details
    : cachedDetails?.data ?? null;
  const activeError = !activeDetails && error?.key === selectedKey ? error.message : null;
  const isLoading = Boolean(entry && !activeDetails && !activeError);
  const displayEntry = activeDetails?.entry ?? entry;
  const cast = activeDetails?.cast ?? [];
  const recommendations = activeDetails?.recommendations ?? [];
  const animePlaylist = activeDetails?.animePlaylist ?? [];
  const trailers = activeDetails?.trailers ?? [];
  const backdropUrl = displayEntry?.backdropUrl ?? entry?.backdropUrl;
  const posterUrl = displayEntry?.posterUrl ?? entry?.posterUrl;
  const recentEntry = findResumeEntry(displayEntry ?? entry, recentlyWatched) as (ResumeMediaEntry & { progressPercent?: number }) | null;
  const completedMovie = displayEntry?.type === 'movie' && (recentEntry?.progressPercent ?? 0) >= 95;
  const resumeEntry = completedMovie ? null : recentEntry;
  const isManga = displayEntry ? isMangaProvider(displayEntry.provider) : false;
  const playHref = displayEntry
    ? buildWatchHref(displayEntry, {
        basePath: experience.watchBasePath,
        episode: resumeEntry?.provider === 'mangadex' ? resumeEntry.episode : resumeEntry?.type === 'tv' ? resumeEntry.episode : undefined,
    language: resumeEntry?.defaultLanguage ?? preferredAnimeLanguage,
        progress: completedMovie ? 0 : resumeEntry?.progressSeconds,
        season: resumeEntry?.provider === 'mangadex' ? resumeEntry.season : resumeEntry?.type === 'tv' ? resumeEntry.season : undefined,
      })
    : '#';
  const playLabel =
    isManga
      ? resumeEntry?.episode
        ? `Continue Ch. ${resumeEntry.episode}`
        : resumeEntry
          ? 'Continue Reading'
          : 'Read'
      : resumeEntry?.type === 'tv' && resumeEntry.episode
        ? resumeEntry.season
          ? `Continue S${resumeEntry.season} E${resumeEntry.episode}`
          : `Continue E${resumeEntry.episode}`
      : resumeEntry?.progressSeconds
        ? 'Continue'
        : 'Play';

  return (
    <AnimatePresence>
      {entry && displayEntry ? (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-[90] flex items-stretch justify-stretch bg-black/85 p-0 text-white backdrop-blur-md sm:items-center sm:justify-center sm:px-3 sm:py-6 md:px-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          <motion.section
            initial={{ opacity: 0, y: 18, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            transition={{ duration: 0.2 }}
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={`${displayEntry.title} details`}
            className="thin-scrollbar relative h-[100dvh] max-h-[100dvh] w-full overflow-y-auto border-white/10 bg-[#111] shadow-2xl sm:h-auto sm:max-h-[92vh] sm:max-w-5xl sm:rounded-xl sm:border"
          >
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              aria-label="Close details"
              className="absolute right-[calc(env(safe-area-inset-right)+1rem)] top-[calc(env(safe-area-inset-top)+1rem)] z-20 flex h-11 w-11 items-center justify-center rounded-full bg-black/60 text-zinc-200 transition-colors hover:bg-black/80 hover:text-white sm:right-4 sm:top-4 sm:h-auto sm:w-auto sm:p-2"
            >
              <X className="h-5 w-5" />
            </button>

            <div className="relative min-h-[20rem] overflow-hidden sm:min-h-[22rem] sm:rounded-t-xl">
              {backdropUrl ? (
                <Image src={backdropUrl} alt="" fill preload sizes="100vw" className="object-cover" />
              ) : null}
              <div className="absolute inset-0 bg-gradient-to-r from-[#111] via-[#111]/75 to-transparent" />
              <div className="absolute inset-0 bg-gradient-to-t from-[#111] via-transparent to-black/50" />

              <div className="relative z-10 grid gap-6 px-5 pb-6 pt-[calc(env(safe-area-inset-top)+4rem)] sm:pb-8 sm:pt-16 md:grid-cols-[13rem_1fr] md:px-8 md:pt-20">
                <div className="relative hidden aspect-[2/3] overflow-hidden rounded-lg bg-zinc-900 shadow-xl md:block">
                  {posterUrl ? <Image src={posterUrl} alt={displayEntry.title} fill sizes="208px" className="object-cover" /> : null}
                </div>

                <div className="flex max-w-2xl flex-col justify-end">
                  <p className="mb-3 text-xs font-bold uppercase tracking-[0.28em] text-zinc-400">
                    {getMediaKindLabel(displayEntry)}
                  </p>
                  <h2 className="text-3xl font-black leading-tight tracking-tight sm:text-4xl md:text-5xl">{displayEntry.title}</h2>
                  <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-zinc-300">
                    {displayEntry.year ? <span>{displayEntry.year}</span> : null}
                    {typeof displayEntry.rating === 'number' ? <span className="text-amber-400">Rating {displayEntry.rating}</span> : null}
                    {typeof displayEntry.voteCount === 'number' ? <span>{displayEntry.voteCount.toLocaleString()} votes</span> : null}
                  </div>
                  {displayEntry.synopsis ? (
                    <p className="mt-4 line-clamp-4 text-sm leading-relaxed text-zinc-200 sm:line-clamp-5 md:text-base">
                      {displayEntry.synopsis}
                    </p>
                  ) : null}
                  <div className="mt-6 flex flex-wrap gap-3">
                    <Link
                      href={playHref}
                      onClick={() => { if (!isManga) rememberPlaybackReturn(displayEntry, experience.id); }}
                      className="inline-flex items-center gap-2 rounded-md bg-white px-5 py-2.5 text-sm font-bold text-black transition-colors hover:bg-zinc-200"
                    >
                      {isManga ? <BookOpen className="h-4 w-4" /> : <Play className="h-4 w-4 fill-current" />}
                      {playLabel}
                    </Link>
                    {displayEntry ? (
                      <div className="inline-flex items-start gap-3">
                        <BookmarkButton
                          entry={displayEntry}
                          experience={experience}
                          onSignInRequired={() => onSignInRequired?.('bookmark')}
                        />
                        {!isManga ? (
                          <LikeButton
                            key={`${displayEntry.provider}:${displayEntry.type}:${displayEntry.id}`}
                            entry={displayEntry}
                            onSignInRequired={() => onSignInRequired?.('like')}
                          />
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {activeError ? <p className="mt-4 text-sm text-amber-300">{activeError}</p> : null}
                </div>
              </div>
            </div>

            <div className="space-y-8 px-5 pb-[calc(env(safe-area-inset-bottom)+2rem)] md:px-8">
              {!isManga ? <WatchOptions entry={displayEntry} /> : null}

              <section>
                <h3 className="mb-3 text-base font-bold">Cast</h3>
                <CastList cast={cast} isLoading={isLoading} personBasePath={experience.personBasePath} />
              </section>

              <section>
                <h3 className="mb-3 text-base font-bold">Trailers</h3>
                <TrailerList isLoading={isLoading} onSelectTrailer={openTrailer} trailers={trailers} />
              </section>

              {experience.id === 'papianime' ? (
                <AnimeSeriesPlaylist
                  entries={animePlaylist}
                  currentId={displayEntry.id}
                  experienceId={experience.id}
                  onSelectEntry={selectRecommendation}
                />
              ) : null}

              {displayEntry ? (
                <MediaComments
                  entry={displayEntry}
                  experience={experience}
                  onSignInRequired={() => onSignInRequired?.('comment')}
                />
              ) : null}

              <section>
                <h3 className="mb-3 text-base font-bold">
                  If you like {displayEntry.title}, you might also like
                </h3>
                <RecommendationCarousel
                  entries={recommendations}
                  isLoading={isLoading}
                  onSelectEntry={selectRecommendation}
                  title={displayEntry.title}
                />
              </section>
            </div>

            {activeTrailer ? <TrailerPlayer key={`${displayEntry.provider}:${displayEntry.id}:${activeTrailer.youtubeId ?? activeTrailer.url}`} entry={displayEntry} trailer={activeTrailer} onClose={closeTrailer} /> : null}
          </motion.section>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
