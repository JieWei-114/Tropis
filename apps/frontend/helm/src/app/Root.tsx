import { lazy, Suspense, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Outlet,
  ScrollRestoration,
  useLocation,
  useNavigate,
} from 'react-router';
import { PrivacyChoices } from '../features/privacy';
import { useTooOld } from '../lib/appUpdate';
import { takePage } from '../lib/returnTo';
import { useAuthStore } from '../state/zustand/authStore';
import { PageFallback } from './PageFallback';
import { PageTracker } from './PageTracker';
import { preload } from './preload';
import { useKeyboardAwareInputs } from './useKeyboardAwareInputs';
import { useNativeBackButton } from './useNativeBackButton';
import { useNativeOAuthCallback } from './useNativeOAuthCallback';

// What a signed-in user needs and what a visitor needs load apart: neither
// downloads the other's form library, menus or pages.
const loadAuth = () => import('../features/auth');
const LoginForm = lazy(() =>
  loadAuth().then((m) => ({ default: m.LoginForm })),
);
const OAuthCallback = lazy(() =>
  loadAuth().then((m) => ({ default: m.OAuthCallback })),
);
const Shell = lazy(() => import('./Shell').then((m) => ({ default: m.Shell })));

// Its chunk is in the shells' own files and the service worker's; where it is
// missing, the error boundary asks for a reload, which is the update.
const UpdateRequired = lazy(() =>
  import('../features/updates').then((m) => ({ default: m.UpdateRequired })),
);

/** What holds on every route, signed in or not. */
export function Root() {
  // Android back gesture -> SPA history. No-op on web and desktop.
  useNativeBackButton();
  // Native OAuth return (custom-scheme deep link) -> /auth/callback.
  useNativeOAuthCallback();
  // Keep a focused field above the soft keyboard. No-op without one.
  useKeyboardAwareInputs();
  const tooOld = useTooOld();
  return (
    <>
      <PageTracker />
      {/* A new page starts at its top; Back returns to where one was. */}
      <ScrollRestoration />
      {tooOld ? (
        <Suspense fallback={<PageFallback />}>
          <UpdateRequired />
        </Suspense>
      ) : (
        <Outlet />
      )}
    </>
  );
}

/** Where an OAuth provider sends the visitor back to, with a one-time code. */
export function OAuthReturn() {
  const login = useAuthStore((s) => s.login);
  const navigate = useNavigate();
  const leave = () => void navigate(takePage(), { replace: true });
  return (
    <main className="min-h-dvh">
      <Suspense fallback={<PageFallback />}>
        <OAuthCallback
          onLogin={(token) => {
            login(token);
            leave();
          }}
          onCancel={leave}
        />
      </Suspense>
    </main>
  );
}

/**
 * The auth gate: an unauthenticated visitor only ever sees the login screen,
 * no nav, no pages. The URL stays, so signing in shows what was asked for.
 */
export function SignedIn() {
  const { t } = useTranslation();
  const authed = useAuthStore((s) => s.authed);
  const userId = useAuthStore((s) => s.userId);
  const restoring = useAuthStore((s) => s.restoring);
  const unreachable = useAuthStore((s) => s.unreachable);
  const restore = useAuthStore((s) => s.restore);
  const login = useAuthStore((s) => s.login);
  const { pathname } = useLocation();

  // The access token lives in memory, so a reload starts signed out until
  // the refresh cookie restores the session. Not on the OAuth callback,
  // which mints its own.
  useEffect(() => void restore(), [restore]);
  // The router went here before anyone was signed in.
  useEffect(() => {
    if (authed) preload(pathname);
  }, [authed, pathname]);

  if (restoring && !authed) {
    return (
      <main className="min-h-dvh">
        <PageFallback />
        {unreachable && (
          <p role="status" className="text-center text-sm text-muted">
            {t('auth.restoreUnreachable')}
          </p>
        )}
      </main>
    );
  }

  // Auth gate: an unauthenticated visitor only ever sees the login screen —
  // no nav, no pages. Everything below renders only once signed in.
  if (!authed) {
    return (
      <main className="min-h-dvh">
        <Suspense fallback={<PageFallback />}>
          <LoginForm onLogin={login} />
        </Suspense>
        <PrivacyChoices />
      </main>
    );
  }

  // Another user (who signed in in another tab) starts with a new one: open
  // dialogs, half-typed forms and what was read are the previous user's.
  return (
    <Suspense fallback={<PageFallback />}>
      <Shell key={userId} />
    </Suspense>
  );
}
