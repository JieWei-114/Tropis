/**
 * TANSTACK QUERY — Tracking insights (user-behavior dashboard).
 * Server data via the SDK's gRPC TrackingService.GetInsights.
 */

import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { usePresenceStore } from '../zustand/presenceStore';

/** How old the insights may get while no push can say they changed. */
const FALLBACK_POLL_MS = 15_000;

const trackingKeys = {
  insights: (days: number) => ['tracking', 'insights', days] as const,
};

/**
 * The event stream announces every tracking batch, and the page refetches on
 * it; polling as well would pay for the same answer twice. So the poll runs
 * only while the stream is closed.
 */
export function useTrackingInsights(days = 7) {
  const streamOpen = usePresenceStore((s) => s.streamOpen);
  return useQuery({
    queryKey: trackingKeys.insights(days),
    queryFn: ({ signal }) => api.fetchTrackingInsights(days, { signal }),
    staleTime: 15_000,
    refetchInterval: streamOpen ? false : FALLBACK_POLL_MS,
  });
}
