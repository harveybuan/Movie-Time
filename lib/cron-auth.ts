import { createHash, timingSafeEqual } from 'node:crypto';

import { readEnv } from '@/lib/env';

/** Vercel sends CRON_SECRET with every scheduled request. Without a configured secret, nobody is authorized. */
export function isScheduledRequest(request: Request): boolean {
  const secret = readEnv('CRON_SECRET');
  if (!secret) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(request.headers.get('authorization') ?? ''), digest(`Bearer ${secret}`));
}
