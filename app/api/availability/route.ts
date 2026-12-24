import { NextResponse } from 'next/server';

import { withApiErrors } from '@/lib/api/with-api-errors';
import { getAvailability } from '@/lib/availability/store';
import { MAX_TITLES_PER_REQUEST, parseAvailabilityKey, type AvailabilityResponse, type TitleRef } from '@/lib/availability/types';
import { clientIp, rateLimit } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const LIVE_CHECKS_PER_REQUEST = 40;
const LIVE_CHECK_TIMEOUT_MS = 6_000;

async function handleGET(request: Request) {
  const limited = rateLimit('availability', clientIp(request), 120, 60_000);
  if (limited) return limited;

  const keys = [...new Set((new URL(request.url).searchParams.get('titles') ?? '').split(',').filter(Boolean))];
  const titles = keys.map(parseAvailabilityKey);
  if (!keys.length || keys.length > MAX_TITLES_PER_REQUEST || titles.includes(null)) {
    return NextResponse.json({ error: 'Invalid titles.' }, { status: 400 });
  }

  const header = request.headers.get('x-vercel-ip-country')?.toUpperCase();
  const country = header && /^[A-Z]{2}$/.test(header) ? header : null;
  const availability = await getAvailability(titles as TitleRef[], { liveLimit: LIVE_CHECKS_PER_REQUEST, timeoutMs: LIVE_CHECK_TIMEOUT_MS });

  const body: AvailabilityResponse = { country, titles: {} };
  for (const [key, { offers }] of availability) {
    const everywhere = offers['*'];
    // TMDB offers mean nothing without a country, so those titles stay unchecked rather than unavailable.
    if (!country && !everywhere && key.startsWith('tmdb:')) continue;
    body.titles[key] = everywhere ?? (country ? offers[country] : undefined) ?? [];
  }
  return NextResponse.json(body, { headers: { 'Cache-Control': 'private, max-age=900' } });
}

export const GET = withApiErrors('GET /api/availability', handleGET);
