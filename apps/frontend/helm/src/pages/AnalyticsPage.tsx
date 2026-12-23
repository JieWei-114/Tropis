import { useEffect, useRef, useState, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary } from '../features/errors';
import { Seo } from '../features/seo';
import { errorMessage } from '../lib/error';
import { eventStream, toAnalyticsEvent } from '../lib/realtime';
import { queryKeys } from '../state/tanstack/queryClient';
import {
  pushRecentEvent,
  useAnalyticsStats,
  useMinutelyStats,
  useRecentEvents,
} from '../state/tanstack/useAnalyticsQuery';
import { useTrackingInsights } from '../state/tanstack/useTrackingQuery';
import {
  StatsCards,
  EventChart,
  MinutelyChart,
  LiveFeed,
  FireEventPanel,
} from '../features/analytics';
import {
  TopPagesTable,
  EventsByNameChart,
  DailyUniquesTable,
  FunnelChart,
} from '../features/behavior';

export function AnalyticsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();

  // Analytics events (ClickHouse) — top metrics, per-type + per-minute charts, live feed.
  const stats = useAnalyticsStats();
  const minutely = useMinutelyStats();
  const recent = useRecentEvents();
  // Tracking insights (7-day) — top pages, funnel, daily uniques.
  const insights = useTrackingInsights(7);

  const [live, setLive] = useState(false);
  const liveTimer = useRef<ReturnType<typeof setTimeout>>();
  const lastInsightRefetch = useRef(0);
  const lastStatsRefetch = useRef(0);

  // A refetch keeps the data on screen while it runs, so a push-driven
  // refresh does not flash the cards into skeletons.
  const refreshStats = useCallback(() => {
    void qc.invalidateQueries({ queryKey: queryKeys.analytics.stats() });
    void qc.invalidateQueries({ queryKey: ['analytics', 'minutely'] });
  }, [qc]);

  const refreshAll = useCallback(() => {
    void qc.invalidateQueries({ queryKey: queryKeys.analytics.all() });
    void qc.invalidateQueries({ queryKey: ['tracking'] });
  }, [qc]);

  useEffect(() => {
    // The event stream feeds both stories: an analytics event goes into the live
    // feed and refreshes the stats, a tracking batch refreshes the behavior
    // insights, both throttled.
    const unsubscribe = eventStream.subscribe(({ payload }) => {
      if (payload.case === 'analyticsEvent') {
        pushRecentEvent(qc, toAnalyticsEvent(payload.value));
        // Throttled like the tracking branch — a burst of events would
        // otherwise fire two RPCs per message.
        const now = Date.now();
        if (now - lastStatsRefetch.current > 2000) {
          lastStatsRefetch.current = now;
          refreshStats();
        }
      } else if (payload.case === 'trackingBatch') {
        setLive(true);
        clearTimeout(liveTimer.current);
        liveTimer.current = setTimeout(() => setLive(false), 8000);
        const now = Date.now();
        if (now - lastInsightRefetch.current > 3000) {
          lastInsightRefetch.current = now;
          void qc.invalidateQueries({ queryKey: ['tracking'] });
        }
      }
    });
    return () => {
      clearTimeout(liveTimer.current);
      unsubscribe();
    };
  }, [qc, refreshStats]);

  const loadError = stats.error ?? minutely.error ?? recent.error;

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 px-8 pt-8 pb-12 max-md:px-4">
      <Seo title={t('analytics.title')} noindex />

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-[-0.4px] text-heading">
              {t('analytics.title')}
            </h1>
            {live && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-[11px] font-medium text-success">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
                {t('analytics.live')}
              </span>
            )}
          </div>
          <p className="text-[13px] text-muted">{t('analytics.subtitle')}</p>
        </div>
        <button
          className="cursor-pointer rounded-lg border border-border bg-card px-4 py-2 text-[13px] font-medium text-soft transition-colors hover:bg-surface"
          onClick={refreshAll}
        >
          {t('common.refresh')}
        </button>
      </header>

      {loadError && (
        <p
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {errorMessage(loadError)}
        </p>
      )}

      <ErrorBoundary name="stats-cards" variant="panel">
        <StatsCards stats={stats.data ?? null} loading={stats.isPending} />
      </ErrorBoundary>

      {/* Main column + activity rail — not a single stacked ribbon. */}
      <div className="grid grid-cols-[minmax(0,1fr)_336px] gap-6 max-[1100px]:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-6">
          <ErrorBoundary name="chart.events" variant="panel">
            <EventChart data={stats.data?.byType ?? []} />
          </ErrorBoundary>
          <ErrorBoundary name="chart.minutely" variant="panel">
            <MinutelyChart data={minutely.data ?? []} />
          </ErrorBoundary>
          <ErrorBoundary name="chart.funnel" variant="panel">
            <FunnelChart
              data={insights.data}
              isLoading={insights.isLoading}
              error={insights.error}
              onRetry={() => void insights.refetch()}
            />
          </ErrorBoundary>
          <div className="grid grid-cols-2 gap-6 max-[720px]:grid-cols-1">
            <ErrorBoundary name="table.top-pages" variant="panel">
              <TopPagesTable
                data={insights.data}
                isLoading={insights.isLoading}
                error={insights.error}
                onRetry={() => void insights.refetch()}
              />
            </ErrorBoundary>
            <ErrorBoundary name="chart.events-by-name" variant="panel">
              <EventsByNameChart
                data={insights.data}
                isLoading={insights.isLoading}
                error={insights.error}
                onRetry={() => void insights.refetch()}
              />
            </ErrorBoundary>
          </div>
          <ErrorBoundary name="table.daily-uniques" variant="panel">
            <DailyUniquesTable
              data={insights.data}
              isLoading={insights.isLoading}
              error={insights.error}
              onRetry={() => void insights.refetch()}
            />
          </ErrorBoundary>
        </div>

        <aside className="flex min-w-0 flex-col gap-6 self-start max-[1100px]:flex-row max-[720px]:flex-col">
          <div className="min-w-0 flex-1">
            <ErrorBoundary name="fire-event" variant="panel">
              <FireEventPanel onEventFired={refreshStats} />
            </ErrorBoundary>
          </div>
          <div className="min-w-0 flex-1 max-[1100px]:min-w-0">
            <ErrorBoundary name="live-feed" variant="panel">
              <LiveFeed events={recent.data ?? []} />
            </ErrorBoundary>
          </div>
        </aside>
      </div>
    </div>
  );
}
