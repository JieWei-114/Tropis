import { stackQuery } from '../features/stack';
import { onboardingQuery } from '../features/workflows';
import { queryClient } from '../state/tanstack/queryClient';

export { StackPage as Page } from './StackPage';

/** What the page asks for as it opens; fresh answers are not asked again. */
export const prefetch = () => {
  void queryClient.prefetchQuery(stackQuery);
  void queryClient.prefetchQuery(onboardingQuery);
};
