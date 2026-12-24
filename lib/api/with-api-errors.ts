import { NextResponse } from 'next/server';

/**
 * Wraps a route handler so an unexpected throw (Couchbase down, a misconfigured
 * environment variable, an upstream outage) becomes a JSON 503 instead of Next's
 * HTML 500 page, which clients then fail to parse with `res.json()`.
 */
export function withApiErrors<Args extends unknown[]>(
  label: string,
  handler: (...args: Args) => Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args: Args) => {
    try {
      return await handler(...args);
    } catch (error) {
      console.error(`${label} failed`, { error: error instanceof Error ? `${error.name}: ${error.message}` : 'UnknownError' });
      return NextResponse.json(
        { error: 'This service is temporarily unavailable. Please try again.' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '5' } },
      );
    }
  };
}
