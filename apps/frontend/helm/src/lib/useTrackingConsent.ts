import { useSyncExternalStore } from 'react';
import { trackingConsent } from './tracking';

/** Whether behaviour tracking is allowed, and what was chosen; live. */
export const useTrackingConsent = () =>
  useSyncExternalStore(trackingConsent.subscribe, trackingConsent.get);
