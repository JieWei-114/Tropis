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

import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useQuery,
  type QueryClient,
} from '@tanstack/react-query';
import {
  fetchMinutelyStats,
  fetchRecent,
  fetchStats,
  getMetricsExport,
  listEvents,
  type AnalyticsEvent,
  type EventType,
} from '../../../lib/api';
import { analyticsKeys } from './keys';

/** Events the live feed keeps. */
export const MAX_FEED = 30;
const MINUTES = 60;

export const statsQuery = queryOptions({
  queryKey: analyticsKeys.stats(),
  queryFn: ({ signal }) => fetchStats({ signal }),
});
export const useAnalyticsStats = () => useQuery(statsQuery);

export const minutelyQuery = queryOptions({
  queryKey: analyticsKeys.minutes(MINUTES),
  queryFn: ({ signal }) => fetchMinutelyStats(MINUTES, { signal }),
});
export const useMinutelyStats = () => useQuery(minutelyQuery);

export const recentQuery = queryOptions({
  queryKey: analyticsKeys.recent(),
  queryFn: async ({ signal }) =>
    (await fetchRecent({ signal })).slice(0, MAX_FEED),
});
export const useRecentEvents = () => useQuery(recentQuery);

export interface EventFilter {
  type: EventType | '';
  user: string;
}

/** The event explorer: 200 rows a page, kept while the list is open. */
export const eventsQuery = ({ type, user }: EventFilter) =>
  infiniteQueryOptions({
    queryKey: analyticsKeys.events(type, user),
    queryFn: ({ pageParam, signal }) =>
      listEvents(
        {
          pageSize: 200,
          pageToken: pageParam,
          eventType: type || undefined,
          userId: user || undefined,
        },
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextPageToken || undefined,
    // It asks again when someone does. By itself it would read every page
    // that is loaded, one after the other.
    staleTime: Infinity,
    meta: { resync: false },
  });
export const useEvents = (filter: EventFilter) =>
  useInfiniteQuery(eventsQuery(filter));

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
  qc.setQueryData<AnalyticsEvent[]>(analyticsKeys.recent(), (prev) => {
    const list = prev ?? [];
    const seen = new Set(list.map((e) => e.eventId));
    const fresh = events.filter(
      (e) => !seen.has(e.eventId) && seen.add(e.eventId),
    );
    if (fresh.length === 0) return list;
    return [...fresh.reverse(), ...list].slice(0, MAX_FEED);
  });
}

const EXPORT_POLL_MS = 2_000;
/** Its download link lives 15 minutes; reading the export again makes a new one. */
const EXPORT_LINK_MS = 10 * 60_000;

/** One export: followed until it is made, then kept downloadable. */
export const useMetricsExport = (id: string) =>
  useQuery({
    queryKey: analyticsKeys.export(id),
    queryFn: ({ signal }) => getMetricsExport(id, { signal }),
    enabled: id !== '',
    refetchInterval: ({ state }) => {
      if (state.data?.status === 'pending') return EXPORT_POLL_MS;
      return state.data?.status === 'ready' && EXPORT_LINK_MS;
    },
    // The interval rests while the tab is hidden, and the link runs out.
    refetchOnWindowFocus: 'always',
  });
