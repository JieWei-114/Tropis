import { peopleQuery } from '../features/points';
import { queryClient } from '../state/tanstack/queryClient';

export { PointsPage as Page } from './PointsPage';

/** What the page asks for as it opens; fresh answers are not asked again. */
export const prefetch = () => {
  void queryClient.prefetchQuery(peopleQuery(''));
};
