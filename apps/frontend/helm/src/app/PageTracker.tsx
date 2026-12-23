import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { tracker } from '../lib/tracking';
import { useTrackingConsent } from '../lib/useTrackingConsent';

/**
 * Fires a `page.view` tracking event on every route change, and for the page
 * someone is on when they agree to tracking. Renders nothing.
 */
export function PageTracker() {
  const { pathname } = useLocation();
  const { allowed } = useTrackingConsent();

  useEffect(() => {
    if (allowed) tracker.page(pathname);
  }, [pathname, allowed]);

  return null;
}
