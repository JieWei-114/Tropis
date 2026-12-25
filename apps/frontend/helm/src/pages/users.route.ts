import { directoryQuery } from '../features/users';
import { onboardingQuery } from '../features/onboarding';
import { queryClient } from '../state/tanstack/queryClient';

export { UsersPage as Page } from './UsersPage';

/** What the page asks for as it opens; fresh answers are not asked again. */
export const prefetch = () => {
  void queryClient.prefetchInfiniteQuery(directoryQuery);
  void queryClient.prefetchQuery(onboardingQuery);
};
