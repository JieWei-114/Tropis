import { Button } from '@/components/ui/button';
import { Suspense, useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Page, Section } from '../components/Page';
import { ErrorBoundary, QueryPanel, QueryState } from '../features/errors';
import { Seo } from '../features/seo';
import type { AnalyticsEvent } from '../lib/api';
import { useFormat } from '../lib/format';
import { eventStream, toAnalyticsDigest } from '../lib/realtime';
import { throttle } from '../lib/throttle';
import { Can } from '../state/Can';
import {
  StatsCards,
  EventTypes,
  MinutelyChart,
  LiveFeed,
  FireEventPanel,
  MetricsExport,
  pushRecentEvents,
  useAnalyticsStats,
  useMinutelyStats,
  useRecentEvents,
} from '../features/analytics';
import { analyticsKeys } from '../features/analytics/api/keys';
import { trackingKeys } from '../features/tracking/api/keys';
import { useSwitchedOff } from '../features/ops';
import {
  DailyVisitors,
  Funnel,
  TopActions,
  TopPages,
  useTrackingInsights,
} from '../features/tracking';

/** Pushed events are put on screen together this often, not one by one. */
const FEED_BATCH_MS = 250;
const STATS_EVERY_MS = 2_000;
const INSIGHTS_EVERY_MS = 3_000;

/** Room for a chart, so the page does not jump when the data arrives. */
const chartSkeleton = (
  <div className="h-65 animate-pulse rounded-lg bg-raised" />
);

const exportSkeleton = (
  <div className="h-40 animate-pulse rounded-xl bg-raised" />
);

/**
 * The files are read from the data platform and kept in object storage. Where
 * either is switched off there is no form, so nobody fills one in for nothing.
 */
function ExportPanel() {
  const { t } = useTranslation();
  const off = useSwitchedOff('warehouse', 'objects');
  if (off === undefined) return exportSkeleton;
  if (off) {
    return (
      <p className="text-ui text-pretty text-muted">
        {t('analytics.export.off')}
      </p>
    );
  }
  return (
    <ErrorBoundary name="metrics-export" variant="panel">
      <Suspense fallback={exportSkeleton}>
        <MetricsExport />
      </Suspense>
    </ErrorBoundary>
  );
}

/**
 * The live feed in a component of its own: it re-renders with every batch of
 * events, and the charts around it do not have to.
 */
function LiveFeedPanel() {
  const { t } = useTranslation();
  return (
    <QueryPanel
      name="live-feed"
      title={t('analytics.liveFeed')}
      query={useRecentEvents()}
      skeleton={chartSkeleton}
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

  // A refetch keeps the data on screen while it runs, so a push-driven
  // refresh does not flash the cards into skeletons.
  const refreshStats = useCallback(() => {
    void qc.invalidateQueries({ queryKey: analyticsKeys.stats() });
    void qc.invalidateQueries({ queryKey: analyticsKeys.minutely() });
  }, [qc]);

  const refreshAll = useCallback(() => {
    void qc.invalidateQueries({ queryKey: analyticsKeys.all() });
    void qc.invalidateQueries({ queryKey: trackingKeys.all() });
  }, [qc]);

  useEffect(() => {
    // The event stream feeds both stories: a digest of new analytics events
    // goes into the live feed and refreshes the stats, a tracking batch
    // refreshes the tracking insights. All throttled, or a burst of events would cost a
    // render and two RPCs each.
    let arrived: AnalyticsEvent[] = [];
    const showArrived = throttle(() => {
      pushRecentEvents(qc, arrived);
      arrived = [];
    }, FEED_BATCH_MS);
    const readStats = throttle(refreshStats, STATS_EVERY_MS);
    const readInsights = throttle(
      () => void qc.invalidateQueries({ queryKey: trackingKeys.all() }),
      INSIGHTS_EVERY_MS,
    );
    const unsubscribe = eventStream.subscribe(({ payload }) => {
      if (payload.case === 'analyticsDigest') {
        arrived.push(...toAnalyticsDigest(payload.value).sample);
        showArrived();
        readStats();
      } else if (payload.case === 'trackingBatch') {
        readInsights();
      }
    });
    return () => {
      for (const throttled of [showArrived, readStats, readInsights]) {
        throttled.cancel();
      }
      unsubscribe();
    };
  }, [qc, refreshStats]);

  return (
    <Page
      title={t('analytics.title')}
      intro={t('analytics.intro')}
      actions={
        <Button variant="secondary" onClick={refreshAll}>
          {t('common.refresh')}
        </Button>
      }
    >
      <Seo title={t('analytics.title')} noindex />

      <ErrorBoundary name="stats-cards" variant="panel">
        <QueryState
          query={stats}
          skeleton={<StatsCards stats={null} loading />}
        >
          {(data) => <StatsCards stats={data} loading={false} />}
        </QueryState>
      </ErrorBoundary>

      <Section
        title={t('analytics.now.title')}
        intro={t('analytics.now.intro')}
      >
        <div className="grid grid-cols-[minmax(0,1fr)_22rem] gap-5 max-rail:grid-cols-1">
          <QueryPanel
            name="chart.minutely"
            title={t('analytics.eventsPerMinute', { zone })}
            query={minutely}
            skeleton={chartSkeleton}
            isEmpty={(data) => data.length === 0}
            empty={t('analytics.minutelyEmpty')}
          >
            {(data) => (
              <MinutelyChart data={data} until={minutely.dataUpdatedAt} />
            )}
          </QueryPanel>
          <LiveFeedPanel />
          <Can perm="analytics:write">
            <div className="col-span-full">
              <ErrorBoundary name="fire-event" variant="panel">
                <FireEventPanel onEventFired={refreshStats} />
              </ErrorBoundary>
            </div>
          </Can>
        </div>
      </Section>

      <Section
        title={t('analytics.what.title')}
        intro={t('analytics.what.intro')}
      >
        <div className="grid grid-cols-3 gap-5 max-rail:grid-cols-1">
          <QueryPanel
            name="chart.events"
            title={t('analytics.eventsByType')}
            query={stats}
            isEmpty={(data) => data.byType.length === 0}
            empty={t('analytics.eventChartEmpty')}
          >
            {(data) => <EventTypes rows={data.byType} />}
          </QueryPanel>
          <QueryPanel
            name="table.top-pages"
            title={t('tracking.topPages')}
            query={insights}
            isEmpty={(data) => data.topPages.length === 0}
            empty={t('tracking.noPageViews')}
          >
            {(data) => <TopPages rows={data.topPages} />}
          </QueryPanel>
          <QueryPanel
            name="chart.events-by-name"
            title={t('tracking.eventsByName')}
            query={insights}
            isEmpty={(data) => data.eventsByName.length === 0}
            empty={t('tracking.noEvents')}
          >
            {(data) => <TopActions rows={data.eventsByName} />}
          </QueryPanel>
        </div>
      </Section>

      <Section
        title={t('analytics.who.title')}
        intro={t('analytics.who.intro')}
      >
        <div className="grid grid-cols-2 gap-5 max-rail:grid-cols-1">
          <QueryPanel
            name="table.daily-uniques"
            title={t('tracking.dailyUniques')}
            query={insights}
            isEmpty={(data) => data.dailyUniques.length === 0}
            empty={t('tracking.noData')}
          >
            {(data) => <DailyVisitors rows={data.dailyUniques} />}
          </QueryPanel>
          <QueryPanel
            name="chart.funnel"
            title={t('tracking.funnelTitle')}
            query={insights}
            isEmpty={(data) => data.funnel.length === 0}
            empty={t('tracking.funnelEmpty')}
          >
            {(data) => <Funnel rows={data.funnel} />}
          </QueryPanel>
        </div>
      </Section>

      <Can perm="analytics:export">
        <Section
          title={t('analytics.export.title')}
          intro={t('analytics.export.intro')}
        >
          <ExportPanel />
        </Section>
      </Can>
    </Page>
  );
}
