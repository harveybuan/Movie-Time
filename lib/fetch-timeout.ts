export const UPSTREAM_TIMEOUT_MS = 8_000;

/**
 * `fetch` that rejects when an upstream stalls, so one slow provider cannot hold a page or API response open.
 *
 * Races a timer instead of passing `AbortSignal.timeout()`: Next skips per-render GET deduplication for any fetch
 * that carries a signal, which would double the calls on pages that share a lookup with `generateMetadata`.
 */
export async function fetchWithTimeout(
  input: string | URL,
  init?: RequestInit,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DOMException(`Upstream did not respond within ${timeoutMs} ms.`, 'TimeoutError')), timeoutMs);
  });
  try {
    return await Promise.race([fetch(input, init), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
