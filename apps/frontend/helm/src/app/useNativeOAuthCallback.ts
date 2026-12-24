import { useEffect, useEffectEvent } from 'react';
import { useNavigate } from 'react-router';
import { onNativeOAuthCallback } from '../lib/api';
import { OAUTH_CALLBACK_PATH } from '../lib/routes';

/**
 * Native shells: an OAuth sign-in finishes in the system browser, which
 * hands `tropis://auth/callback#code=...` back to the app. This routes it to
 * the in-app callback page, which trades the code like the web flow does.
 * No-op in a browser.
 */
export function useNativeOAuthCallback(): void {
  const navigate = useNavigate();
  // An effect event: useNavigate changes identity on every route change, and
  // subscribing again would deliver a callback twice.
  const land = useEffectEvent((code: string) => {
    void navigate(
      {
        pathname: OAUTH_CALLBACK_PATH,
        hash: `code=${encodeURIComponent(code)}`,
      },
      { replace: true },
    );
  });
  useEffect(() => onNativeOAuthCallback((code) => land(code)), []);
}
