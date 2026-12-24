/**
 * TANSTACK QUERY — Query Client
 *
 * Central config for all queries in the app.
 * QueryClient manages the cache, background refetch, and deduplication.
 *
 * Key concepts:
 *   staleTime    — how long cached data is considered fresh (no refetch)
 *   gcTime       — how long unused cache entries are kept in memory
 *   retry        — how many times to retry on error
 *   refetchOnWindowFocus — refetch when user tabs back to the window
 */

import { QueryClient } from '@tanstack/react-query';
import { parseApiError } from '../../lib/error';

/** Attempts after the first: enough to ride out a blip, not to hide an outage. */
const MAX_RETRIES = 2;

/**
 * Retries only what can succeed on a second try, which the error catalog
 * marks `retryable`: a network error or timeout, an aborted transaction
 * (409), 429, and 502–504. A 403, a 404, a validation error or a plain 500
 * gives the same answer every time, so retrying only makes the user wait
 * longer for it.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  return failureCount < MAX_RETRIES && parseApiError(error).retryable;
}

/*
 * networkMode 'always': offline, a call fails at once and says so. By default
 * TanStack holds it back until the connection returns, so a form would show
 * "Saving…" without end, and points someone gave up giving would still be
 * given later.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000, // data is fresh for 30s — no background refetch within this window
      gcTime: 5 * 60_000, // keep unused cache for 5 min
      retry: shouldRetry,
      refetchOnWindowFocus: true, // refetch when user switches back to tab (great UX)
      refetchOnReconnect: true, // off by default with networkMode 'always'
      networkMode: 'always',
    },
    mutations: {
      retry: 0,
      networkMode: 'always',
    },
  },
});
