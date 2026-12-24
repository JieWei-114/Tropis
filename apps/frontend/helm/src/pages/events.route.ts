import { eventsQuery } from '../features/analytics';
import { queryClient } from '../state/tanstack/queryClient';

export { EventsPage as Page } from './EventsPage';

/** What the page asks for as it opens; fresh answers are not asked again. */
export const prefetch = () => {
  // With a filter in the URL the page asks for something else.
  if (window.location.search) return;
  void queryClient.prefetchInfiniteQuery(eventsQuery({ type: '', user: '' }));
};
