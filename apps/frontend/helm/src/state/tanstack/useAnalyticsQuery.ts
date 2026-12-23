/**
 * TANSTACK QUERY — Analytics (ClickHouse stats, per-minute counts, recent
 * events). Server data via the SDK's AnalyticsService.
 *
 * On queries rather than hand-written fetches, so these calls get what every
 * other read gets: the retry rule, cancellation, deduplication, and an error
 * state the page can show. A realtime push updates the cache directly
 * (`pushRecentEvents`) or marks it stale; it never replaces the API as the
 * source of truth.
 */

import { useQuery, type QueryClient } from '@tanstack/react-query';
import {
  fetchMinutelyStats,
  fetchRecent,
  fetchStats,
  type AnalyticsEvent,
} from '../../lib/api';
import { queryKeys } from './queryClient';

/** Events the live feed keeps. */
export const MAX_FEED = 30;
const MINUTES = 60;

export function useAnalyticsStats() {
  return useQuery({
    queryKey: queryKeys.analytics.stats(),
    queryFn: ({ signal }) => fetchStats({ signal }),
  });
}

export function useMinutelyStats() {
  return useQuery({
    queryKey: queryKeys.analytics.minutely(MINUTES),
    queryFn: ({ signal }) => fetchMinutelyStats(MINUTES, { signal }),
  });
}

export function useRecentEvents() {
  return useQuery({
    queryKey: queryKeys.analytics.recent(),
    queryFn: async ({ signal }) =>
      (await fetchRecent({ signal })).slice(0, MAX_FEED),
  });
}

/**
 * Puts pushed events, oldest first, at the top of the live feed. A push
 * carries the event itself, so its eventId is the one the recent query
 * returns: a redelivered push, or one the next fetch already has, is not
 * shown twice.
 */
export function pushRecentEvents(
  qc: QueryClient,
  events: AnalyticsEvent[],
): void {
  qc.setQueryData<AnalyticsEvent[]>(queryKeys.analytics.recent(), (prev) => {
    const list = prev ?? [];
    const seen = new Set(list.map((e) => e.eventId));
    const fresh = events.filter(
      (e) => !seen.has(e.eventId) && seen.add(e.eventId),
    );
    if (fresh.length === 0) return list;
    return [...fresh.reverse(), ...list].slice(0, MAX_FEED);
  });
}
