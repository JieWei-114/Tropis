/**
 * WORKFLOWS FEATURE — reads the onboarding Temporal workflows of the tenant
 * (UserAdminService.ListOnboarding, admins only). Feeds the per-user
 * follow-up badge (Users) and the running/completed counts on the Stack
 * page's Temporal row.
 *
 * Kept current without polling: a new run arrives as a `userCreated` event
 * (useRealtimeSync), and the end of one over the server stream
 * WatchOnboarding. Only the run that started first is watched. They all wait
 * equally long, so it ends first; the list is then read again and the next
 * one takes its place. One stream, however many runs: over HTTP/1.1 a browser
 * has six connections per host, which a stream per row would use up.
 */
import { useEffect } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  listOnboardingWorkflows,
  watchOnboarding,
  type OnboardingWorkflow,
  type OnboardingWorkflows,
} from '../../../lib/api';
import { workflowKeys } from './keys';

const EMPTY: OnboardingWorkflows = {
  available: false,
  summary: { running: 0, completed: 0 },
  items: [],
};

/**
 * The list may show a run as running a moment longer than the run itself
 * does; reading it at once would find the same run to watch, over and over.
 */
const SETTLE_MS = 2_000;
/** After a stream that broke, before the list is read again. */
const RETRY_MS = 10_000;

export const onboardingQuery = queryOptions({
  queryKey: workflowKeys.onboarding(),
  queryFn: ({ signal }): Promise<OnboardingWorkflows> =>
    listOnboardingWorkflows({ signal }),
  staleTime: 10_000,
  retry: false,
});

export function useOnboardingWorkflows() {
  const qc = useQueryClient();
  const query = useQuery(onboardingQuery);
  const data = query.data ?? EMPTY;

  const watched = firstRunning(data.items)?.userId;
  // Part of the effect: the same run, still there after a broken stream, is
  // watched again once the list was read again.
  const readAt = query.dataUpdatedAt;
  useEffect(() => {
    if (!watched) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readAgainIn = (ms: number) => {
      if (stop.signal.aborted) return;
      timer = setTimeout(
        () => void qc.invalidateQueries({ queryKey: workflowKeys.all() }),
        ms,
      );
    };
    void (async () => {
      try {
        for await (const run of watchOnboarding(watched, {
          signal: stop.signal,
        })) {
          if (run.closeTime) readAgainIn(SETTLE_MS);
        }
      } catch {
        readAgainIn(RETRY_MS);
      }
    })();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [watched, readAt, qc]);

  const byUser = new Map(data.items.map((w) => [w.userId, w]));
  return { ...query, data, byUser };
}

function firstRunning(
  runs: OnboardingWorkflow[],
): OnboardingWorkflow | undefined {
  return runs
    .filter((r) => r.status === 'RUNNING')
    .sort((a, b) => (a.startTime ?? '').localeCompare(b.startTime ?? ''))[0];
}
