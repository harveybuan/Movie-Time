import { NextResponse } from 'next/server';

import { withApiErrors } from '@/lib/api/with-api-errors';
import { isCountryCovered } from '@/lib/availability/sources';
import { getAvailability } from '@/lib/availability/store';
import { MAX_TITLES_PER_REQUEST, parseAvailabilityKey, type AvailabilityResponse, type TitleRef } from '@/lib/availability/types';
import { clientIp, rateLimit } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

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
  const [availability, covered] = await Promise.all([
    getAvailability(titles as TitleRef[], LIVE_CHECK_TIMEOUT_MS),
    country ? isCountryCovered(country) : false,
  ]);

  const body: AvailabilityResponse = { country, titles: {} };
  for (const [key, { offers }] of availability) {
    const found = offers['*'] ?? (country ? offers[country] : undefined);
    // "No offers" only means something in a country TMDB has data for. Elsewhere the title stays unchecked.
    if (!found && key.startsWith('tmdb:') && !covered) continue;
    body.titles[key] = found ?? [];
  }
  return NextResponse.json(body, { headers: { 'Cache-Control': 'private, max-age=900' } });
}

export const GET = withApiErrors('GET /api/availability', handleGET);
