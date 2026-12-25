import { deadJobsQuery, stackQuery } from '../features/ops';
import { queryClient } from '../state/tanstack/queryClient';
import { meQuery } from '../state/tanstack/usePermissions';

export { OperationsPage as Page } from './OperationsPage';

/**
 * What the page asks for as it opens; fresh answers are not asked again. The
 * rest waits to hear what this installation runs on.
 */
export const prefetch = () => {
  void queryClient.prefetchQuery(stackQuery);
  const permissions = queryClient.getQueryData(meQuery.queryKey)?.permissions;
  if (permissions?.includes('ops:list')) {
    void queryClient.prefetchQuery(deadJobsQuery);
  }
};
