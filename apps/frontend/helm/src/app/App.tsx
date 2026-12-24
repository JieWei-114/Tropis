import { lazy, Suspense, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, useLocation, useNavigate } from 'react-router';
import { ErrorBoundary } from '../features/errors';
import { PrivacyChoices } from '../features/privacy';
import { OAUTH_CALLBACK_PATH } from '../lib/routes';
import { PageFallback } from './PageFallback';
import { PageTracker } from './PageTracker';
import { useNativeBackButton } from './useNativeBackButton';
import { useNativeOAuthCallback } from './useNativeOAuthCallback';
import { useKeyboardAwareInputs } from './useKeyboardAwareInputs';
import { ThemeProvider } from './ThemeProvider';
import type { RealtimeEvent } from '../lib/realtime';
import { useRealtimeSync } from './useRealtimeSync';
import { useAuthStore } from '../state/zustand/authStore';
import { useToastStore } from '../state/zustand/toastStore';
import { queryClient } from '../state/tanstack/queryClient';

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

function AppInner() {
  // Android back gesture -> SPA history. No-op on web and desktop.
  useNativeBackButton();
  // Native OAuth return (custom-scheme deep link) -> /auth/callback.
  useNativeOAuthCallback();
  // Keep a focused field above the soft keyboard. No-op without one.
  useKeyboardAwareInputs();
  const { t } = useTranslation();
  const authed = useAuthStore((s) => s.authed);
  const restoring = useAuthStore((s) => s.restoring);
  const unreachable = useAuthStore((s) => s.unreachable);
  const restore = useAuthStore((s) => s.restore);
  const login = useAuthStore((s) => s.login);
  const push = useToastStore((s) => s.push);

  const location = useLocation();
  const onOAuthCallback = location.pathname === OAUTH_CALLBACK_PATH;

  // The access token lives in memory, so a reload starts signed out until
  // the refresh cookie restores the session. The OAuth callback mints its
  // own session instead.
  useEffect(() => {
    if (!onOAuthCallback) void restore();
  }, [onOAuthCallback, restore]);
  const navigate = useNavigate();
  const leaveOAuthCallback = useCallback(() => {
    void navigate('/', { replace: true });
  }, [navigate]);
  const finishOAuth = useCallback(
    (token: string) => {
      login(token);
      leaveOAuthCallback();
    },
    [login, leaveOAuthCallback],
  );

  const announce = useCallback(
    ({ payload }: RealtimeEvent) => {
      if (payload.case === 'userCreated') {
        const name = payload.value.name || t('toasts.someone');
        push({
          type: 'success',
          title: t('toasts.newUserTitle'),
          message: t('toasts.newUserJoined', { name }),
        });
      } else if (payload.case === 'userUpdated') {
        // Sent only to the user whose account it is.
        push({
          type: 'info',
          title: t('toasts.userUpdatedTitle'),
          message: t('toasts.userUpdatedBody'),
        });
      } else if (payload.case === 'notification') {
        push({
          type: 'info',
          title: t('toasts.notification'),
          message: payload.value.message,
        });
      }
    },
    [push, t],
  );

  const live = useRealtimeSync(authed, announce);

  // OAuth providers redirect here with a one-time code; it is handled before
  // the auth gate because the visitor is not signed in yet.
  if (onOAuthCallback) {
    return (
      <main className="min-h-dvh">
        <Suspense fallback={<PageFallback />}>
          <OAuthCallback onLogin={finishOAuth} onCancel={leaveOAuthCallback} />
        </Suspense>
      </main>
    );
  }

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

  return (
    <Suspense fallback={<PageFallback />}>
      <Shell live={live} />
    </Suspense>
  );
}

export default function App() {
  return (
    // The outermost boundary covers what the route boundary cannot: the login
    // and OAuth screens, the theme provider and the shell itself.
    <ErrorBoundary name="app">
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <BrowserRouter>
            <PageTracker />
            <AppInner />
          </BrowserRouter>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
