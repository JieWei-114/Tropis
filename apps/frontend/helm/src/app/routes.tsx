import { lazy, type ReactNode } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import { OAUTH_CALLBACK_PATH } from '../lib/routes';
import { pages, preload, type PagePath } from './preload';
import { OAuthReturn, Root, SignedIn } from './Root';
import { RouteError } from './RouteError';

function page(path: PagePath): RouteObject {
  const Page = lazy(() => pages[path]().then((m) => ({ default: m.Page })));
  return {
    path,
    element: <Page />,
    // Starts the reads and does not wait for them: the page has a skeleton
    // for each, and a slow one must not hold up the navigation.
    loader: () => {
      preload(path);
      return null;
    },
  };
}

const home: ReactNode = <Navigate to="/analytics" replace />;

export const routes: RouteObject[] = [
  {
    element: <Root />,
    errorElement: <RouteError />,
    // The loaders do not wait, so there is nothing to show meanwhile.
    HydrateFallback: () => null,
    children: [
      // Before the sign-in gate: the visitor is not signed in yet.
      { path: OAUTH_CALLBACK_PATH, element: <OAuthReturn /> },
      {
        element: <SignedIn />,
        children: [
          page('/analytics'),
          page('/events'),
          page('/users'),
          page('/points'),
          page('/stack'),
          { path: '/behavior', element: home },
          { path: '*', element: home },
        ],
      },
    ],
  },
];
