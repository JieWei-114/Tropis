import { lazy, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate } from 'react-router';
import { meQuery, usePermissions } from '../state/tanstack/usePermissions';
import { PageFallback } from './PageFallback';
import { homeOf, mayOpen, type PagePath } from './preload';

// Few people ever see it.
const NoAccess = lazy(() =>
  import('./NoAccess').then((m) => ({ default: m.NoAccess })),
);

/**
 * A page for those who may see it; for anyone else, once their permissions
 * are known, one calm answer instead of a page of failed reads.
 */
export function Allowed({
  path,
  children,
}: {
  path: PagePath;
  children: ReactNode;
}) {
  return mayOpen(path, usePermissions()) ? children : <NoAccess />;
}

/** Waits for the permissions: a page that is then taken away is worse. */
export function Home() {
  const me = useQuery(meQuery);
  if (me.isPending) return <PageFallback />;
  return <Navigate to={homeOf(me.data?.permissions)} replace />;
}
