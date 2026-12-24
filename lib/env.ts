// Hosting dashboards (Vercel, Netlify) store pasted `.env` lines literally, so a value
// entered as "abc" arrives with its quotes. Every server-side secret/URL read goes
// through here so a quoted value behaves the same as an unquoted one.
export type EnvSource = Record<string, string | undefined>;

export function cleanEnvValue(raw: string | undefined | null): string | null {
  let value = raw?.trim();
  if (!value) return null;
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1).trim();
  }
  return value || null;
}

export function readEnv(name: string, env: EnvSource = process.env): string | null {
  return cleanEnvValue(env[name]);
}

export function readFirstEnv(env: EnvSource, ...names: string[]): string | null {
  for (const name of names) {
    const value = readEnv(name, env);
    if (value) return value;
  }
  return null;
}

function isLocalHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0' || hostname === '[::1]';
}

/** True on a hosted deployment, where the request host — not a copied local URL — is the real origin. */
export function isHostedDeployment(env: EnvSource = process.env): boolean {
  return Boolean(readEnv('VERCEL', env) || readEnv('NETLIFY', env) || readEnv('CF_PAGES', env));
}

/**
 * Auth.js reads AUTH_URL/NEXTAUTH_URL straight from process.env on every request and
 * rewrites the request origin with it. A quoted value makes `new URL()` throw (every
 * /api/auth/* call 500s and sign-in shows as "unavailable"); a localhost value copied
 * from .env.example sends Google's redirect_uri to localhost. Repair both in place.
 */
export function normalizeAuthEnvironment(env: EnvSource = process.env): void {
  for (const name of ['AUTH_SECRET', 'NEXTAUTH_SECRET', 'AUTH_TRUST_HOST', 'AUTH_URL', 'NEXTAUTH_URL']) {
    if (env[name] === undefined) continue;
    const value = cleanEnvValue(env[name]);
    if (value) env[name] = value;
    else delete env[name];
  }

  for (const name of ['AUTH_URL', 'NEXTAUTH_URL']) {
    const value = env[name];
    if (!value) continue;
    try {
      const url = new URL(value);
      if (isHostedDeployment(env) && isLocalHostname(url.hostname)) {
        console.warn(`${name} points at ${url.hostname} on a hosted deployment; ignoring it and using the request host.`);
        delete env[name];
      }
    } catch {
      console.warn(`${name} is not a valid absolute URL; ignoring it and using the request host.`);
      delete env[name];
    }
  }

  // Auth.js trusts the Host header automatically on Vercel and Cloudflare Pages but not on
  // Netlify, where every auth request otherwise fails with UntrustedHost.
  if (!env.AUTH_TRUST_HOST && isHostedDeployment(env)) env.AUTH_TRUST_HOST = 'true';
}
