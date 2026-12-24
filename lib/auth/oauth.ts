import { readFirstEnv, type EnvSource } from '../env';

export interface GoogleOAuthCredentials {
  clientId: string;
  clientSecret: string;
}

export function getGoogleOAuthCredentials(env: EnvSource = process.env): GoogleOAuthCredentials | null {
  const clientId = readFirstEnv(env, 'AUTH_GOOGLE_ID', 'GOOGLE_CLIENT_ID', 'GOOGLE_ID');
  const clientSecret = readFirstEnv(env, 'AUTH_GOOGLE_SECRET', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_SECRET');

  if (!clientId || !clientSecret) {
    if (clientId || clientSecret) {
      console.warn('Google sign-in is disabled: set both AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET.');
    }
    return null;
  }

  return { clientId, clientSecret };
}
