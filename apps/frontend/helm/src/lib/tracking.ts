/**
 * App-wide user-behavior tracker singleton.
 *
 * Delivery: batches to POST /api/v1/track (REST — sendBeacon-compatible),
 * then backend → Pulsar → TrackingProcessor → ClickHouse.
 *
 * Usage: explicit calls — `tracker.track(TRACKING_EVENTS.NAV_CLICK.name, { to })` (names come from
 * the @tropis/shared TRACKING_EVENTS dictionary — see docs/tracking-plan.md),
 * `tracker.page(path)` via <PageTracker /> on route change,
 * `tracker.identify(userId)` after login. None of it stores or sends anything
 * until the person agreed (`trackingConsent`, asked by <PrivacyChoices />).
 */

import { createTracker, createTrackingConsent } from '@tropis/sdk/tracking';
import { getToken } from './api';
import { env } from './env';

/** Opt-in for everyone: the console does not know which country it is used in. */
export const trackingConsent = createTrackingConsent();

export const tracker = createTracker({
  consent: trackingConsent,
  endpoint: `${env.VITE_API_BASE_URL}/api/v1/track`,
  tenantId: env.VITE_TENANT_ID,
  getToken,
});
