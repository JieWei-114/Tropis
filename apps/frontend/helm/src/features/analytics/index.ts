// Public surface of the analytics feature — pages import from here only.
import { lazy } from 'react';

export { StatsCards } from './components/StatsCards';
export { EventBadge } from './components/EventBadge';
export { EventTypes } from './components/EventTypes';
export { MinutelyChart } from './components/MinutelyChart';
export { EventExplorer } from './components/EventExplorer';
export { LiveFeed } from './components/LiveFeed';
export { FireEventPanel } from './components/FireEventPanel';
export { useEventView } from './useEventView';
export {
  eventsQuery,
  minutelyQuery,
  pushRecentEvents,
  recentQuery,
  statsQuery,
  useAnalyticsStats,
  useEvents,
  useMinutelyStats,
  useRecentEvents,
} from './api/queries';

/** Loaded for those who may use it. */
export const MetricsExport = lazy(() => import('./components/MetricsExport'));

/** Loaded with the first page that shows it: its chart library is not small. */
export const LiveRateChart = lazy(() => import('./components/LiveRateChart'));
