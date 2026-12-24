import { useEffect, useRef, useState, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary, QueryPanel, QueryState } from '../features/errors';
import { Seo } from '../features/seo';
import type { AnalyticsEvent } from '../lib/api';
import { useFormat } from '../lib/format';
import { eventStream, toAnalyticsEvent } from '../lib/realtime';
import { throttle } from '../lib/throttle';
import { Can } from '../state/Can';
import {
  StatsCards,
  EventChart,
  MinutelyChart,
  LiveFeed,
  FireEventPanel,
  pushRecentEvents,
  useAnalyticsStats,
  useMinutelyStats,
  useRecentEvents,
} from '../features/analytics';
import { analyticsKeys } from '../features/analytics/api/keys';
import { behaviorKeys } from '../features/behavior/api/keys';
import {
  TopPagesTable,
  EventsByNameChart,
  DailyUniquesTable,
  FunnelChart,
  useTrackingInsights,
} from '../features/behavior';

/** Pushed events are put on screen together this often, not one by one. */
const FEED_BATCH_MS = 250;
const STATS_EVERY_MS = 2_000;
const INSIGHTS_EVERY_MS = 3_000;
/** "Live" stays lit this long after the last batch. */
const LIVE_MS = 8_000;

/** Room for a chart, so the page does not jump when the data arrives. */
const chartSkeleton = (
  <div className="h-[260px] animate-pulse rounded-lg bg-raised" />
);

/**
 * The live feed in a component of its own: it re-renders with every batch of
 * events, and the charts around it do not have to.
 */
function LiveFeedPanel() {
  const { t } = useTranslation();
  return (
    <QueryPanel
      name="live-feed"
      title={
        <>
          {t('analytics.liveFeed')}{' '}
          <span className="ml-1.5 inline-block h-2 w-2 animate-blink rounded-full bg-success" />{' '}
          {t('analytics.live')}
        </>
      }
      query={useRecentEvents()}
      isEmpty={(events) => events.length === 0}
      empty={t('analytics.waitingForEvents')}
    >
      {(events) => <LiveFeed events={events} />}
    </QueryPanel>
  );
}

export function AnalyticsPage() {
  const { t } = useTranslation();
  const { zone } = useFormat();
  const qc = useQueryClient();

  // Analytics events (ClickHouse) — top metrics, per-type + per-minute charts.
  const stats = useAnalyticsStats();
  const minutely = useMinutelyStats();
  // Tracking insights (7-day) — top pages, funnel, daily uniques.
  const insights = useTrackingInsights(7);

  const [live, setLive] = useState(false);
  const liveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // A refetch keeps the data on screen while it runs, so a push-driven
  // refresh does not flash the cards into skeletons.
  const refreshStats = useCallback(() => {
    void qc.invalidateQueries({ queryKey: analyticsKeys.stats() });
    void qc.invalidateQueries({ queryKey: analyticsKeys.minutely() });
  }, [qc]);

  const refreshAll = useCallback(() => {
    void qc.invalidateQueries({ queryKey: analyticsKeys.all() });
    void qc.invalidateQueries({ queryKey: behaviorKeys.all() });
  }, [qc]);

  useEffect(() => {
    // The event stream feeds both stories: an analytics event goes into the
    // live feed and refreshes the stats, a tracking batch refreshes the
    // behavior insights. All throttled, or a burst of events would cost a
    // render and two RPCs each.
    let arrived: AnalyticsEvent[] = [];
    const showArrived = throttle(() => {
      pushRecentEvents(qc, arrived);
      arrived = [];
    }, FEED_BATCH_MS);
    const readStats = throttle(refreshStats, STATS_EVERY_MS);
    const readInsights = throttle(
      () => void qc.invalidateQueries({ queryKey: behaviorKeys.all() }),
      INSIGHTS_EVERY_MS,
    );
    const unsubscribe = eventStream.subscribe(({ payload }) => {
      if (payload.case === 'analyticsEvent') {
        arrived.push(toAnalyticsEvent(payload.value));
        showArrived();
        readStats();
      } else if (payload.case === 'trackingBatch') {
        setLive(true);
        clearTimeout(liveTimer.current);
        liveTimer.current = setTimeout(() => setLive(false), LIVE_MS);
        readInsights();
      }
    });
    return () => {
      clearTimeout(liveTimer.current);
      for (const throttled of [showArrived, readStats, readInsights]) {
        throttled.cancel();
      }
      unsubscribe();
    };
  }, [qc, refreshStats]);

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

      <ErrorBoundary name="stats-cards" variant="panel">
        <QueryState
          query={stats}
          skeleton={<StatsCards stats={null} loading />}
        >
          {(data) => <StatsCards stats={data} loading={false} />}
        </QueryState>
      </ErrorBoundary>

      {/* Main column + activity rail — not a single stacked ribbon. */}
      <div className="grid grid-cols-[minmax(0,1fr)_336px] gap-6 max-[1100px]:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-6">
          <QueryPanel
            name="chart.events"
            title={t('analytics.eventsByType')}
            query={stats}
            skeleton={chartSkeleton}
            isEmpty={(data) => data.byType.length === 0}
            empty={t('analytics.eventChartEmpty')}
          >
            {(data) => <EventChart data={data.byType} />}
          </QueryPanel>
          <QueryPanel
            name="chart.minutely"
            title={t('analytics.eventsPerMinute', { zone })}
            query={minutely}
            skeleton={chartSkeleton}
            isEmpty={(data) => data.length === 0}
            empty={t('analytics.minutelyEmpty')}
          >
            {(data) => <MinutelyChart data={data} />}
          </QueryPanel>
          <QueryPanel
            name="chart.funnel"
            title={t('behavior.funnelTitle')}
            query={insights}
            isEmpty={(data) => data.funnel.length === 0}
            empty={t('behavior.funnelEmpty')}
          >
            {(data) => <FunnelChart rows={data.funnel} />}
          </QueryPanel>
          <div className="grid grid-cols-2 gap-6 max-[720px]:grid-cols-1">
            <QueryPanel
              name="table.top-pages"
              title={t('behavior.topPages')}
              query={insights}
              isEmpty={(data) => data.topPages.length === 0}
              empty={t('behavior.noPageViews')}
            >
              {(data) => <TopPagesTable rows={data.topPages} />}
            </QueryPanel>
            <QueryPanel
              name="chart.events-by-name"
              title={t('behavior.eventsByName')}
              query={insights}
              isEmpty={(data) => data.eventsByName.length === 0}
              empty={t('behavior.noEvents')}
            >
              {(data) => <EventsByNameChart rows={data.eventsByName} />}
            </QueryPanel>
          </div>
          <QueryPanel
            name="table.daily-uniques"
            title={t('behavior.dailyUniques')}
            query={insights}
            isEmpty={(data) => data.dailyUniques.length === 0}
            empty={t('behavior.noData')}
          >
            {(data) => <DailyUniquesTable rows={data.dailyUniques} />}
          </QueryPanel>
        </div>

        <aside className="flex min-w-0 flex-col gap-6 self-start max-[1100px]:flex-row max-[720px]:flex-col">
          <Can perm="analytics:write">
            <div className="min-w-0 flex-1">
              <ErrorBoundary name="fire-event" variant="panel">
                <FireEventPanel onEventFired={refreshStats} />
              </ErrorBoundary>
            </div>
          </Can>
          <div className="min-w-0 flex-1 max-[1100px]:min-w-0">
            <LiveFeedPanel />
          </div>
        </aside>
      </div>
    </div>
  );
}
