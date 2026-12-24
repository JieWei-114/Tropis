import { stackQuery } from '../features/ops';
import { onboardingQuery } from '../features/onboarding';
import { queryClient } from '../state/tanstack/queryClient';

export { StackPage as Page } from './StackPage';

/** What the page asks for as it opens; fresh answers are not asked again. */
export const prefetch = () => {
  void queryClient.prefetchQuery(stackQuery);
  void queryClient.prefetchQuery(onboardingQuery);
};
