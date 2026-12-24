import * as Ably from 'ably';
import { NextResponse } from 'next/server';

import { withApiErrors } from '@/lib/api/with-api-errors';
import { auth } from '@/lib/auth';
import { readEnv } from '@/lib/env';
import { rateLimit } from '@/lib/rate-limit';
import { libraryChannelName } from '@/lib/realtime/library-events';

export const dynamic = 'force-dynamic';

async function handleGET() {
  const headers = { 'Cache-Control': 'private, no-store' };
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  const limited = rateLimit('realtime-token', session.user.id, 20, 60_000);
  if (limited) return limited;

  const key = readEnv('ABLY_API_KEY');
  if (!key) return NextResponse.json({ error: 'Live updates are not configured.' }, { status: 503, headers });

  // Listen only, and only to this account's own channel.
  const tokenRequest = await new Ably.Rest({ key }).auth.createTokenRequest({
    capability: JSON.stringify({ [libraryChannelName(session.user.id)]: ['subscribe'] }),
    clientId: session.user.id,
    ttl: 60 * 60 * 1000,
  });
  return NextResponse.json(tokenRequest, { headers });
}

export const GET = withApiErrors('GET /api/realtime/token', handleGET);
