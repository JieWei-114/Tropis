import { minutelyQuery, recentQuery, statsQuery } from '../features/analytics';
import { insightsQuery } from '../features/behavior';
import { queryClient } from '../state/tanstack/queryClient';

export { AnalyticsPage as Page } from './AnalyticsPage';

/** What the page asks for as it opens; fresh answers are not asked again. */
export const prefetch = () => {
  void queryClient.prefetchQuery(statsQuery);
  void queryClient.prefetchQuery(minutelyQuery);
  void queryClient.prefetchQuery(recentQuery);
  void queryClient.prefetchQuery(insightsQuery(7));
};
