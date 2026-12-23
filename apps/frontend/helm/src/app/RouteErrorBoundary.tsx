import type { ReactNode } from 'react';
import { useLocation } from 'react-router';
import { ErrorBoundary } from '../features/errors';

/**
 * The boundary around the routes, remounted on every path change. Without
 * the key it keeps its error across navigation, so one crashed page would
 * show the fallback on every route until "Try again".
 */
export function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary name="route" key={pathname}>
      {children}
    </ErrorBoundary>
  );
}
