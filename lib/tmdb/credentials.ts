import { readEnv } from '@/lib/env';

export interface TmdbCredentials {
  apiKey?: string;
  bearerToken?: string;
}

export function readTmdbCredentials(): TmdbCredentials | null {
  // Accept a token pasted with its "Bearer " prefix; sending "Bearer Bearer ..." makes TMDB return 401.
  const bearerToken = readEnv('TMDB_API_TOKEN')?.replace(/^Bearer\s+/i, '') || undefined;
  const apiKey = readEnv('TMDB_API_KEY') || undefined;
  return bearerToken || apiKey ? { apiKey, bearerToken } : null;
}
