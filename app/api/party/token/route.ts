import * as Ably from 'ably';
import { NextResponse } from 'next/server';

import { rateLimit } from '@/lib/rate-limit';

import { auth } from '@/lib/auth';
import { withApiErrors } from '@/lib/api/with-api-errors';
import { readEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';

async function handleGET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Sign in to join a watch party.' }, { status: 401 });
  const limited = rateLimit('party-token', session.user.id, 20, 60_000);
  if (limited) return limited;

  const key = readEnv('ABLY_API_KEY');
  if (!key) return NextResponse.json({ error: 'Watch party is not configured.' }, { status: 503 });

  const rest = new Ably.Rest({ key });
  const tokenRequest = await rest.auth.createTokenRequest({
    capability: JSON.stringify({ 'party-sync:*': ['subscribe', 'publish', 'history'], 'party:*': ['*'] }),
    clientId: session.user.id,
    ttl: 60 * 60 * 1000,
  });
  return NextResponse.json(tokenRequest);
}

export const GET = withApiErrors('GET /api/party/token', handleGET);
