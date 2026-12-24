import { recordTrackingConsent } from './api';
import { reportError } from './telemetry';
import { trackingConsent } from './tracking';

/** The wording of <PrivacyChoices />. Raise it when its meaning changes. */
const NOTICE = '2026-12';

/** What the server was last told, so a reload does not tell it again. */
const RECORDED_KEY = 'trk_consent_recorded';

const recorded = {
  get: () => {
    try {
      return localStorage.getItem(RECORDED_KEY);
    } catch {
      return null; // storage blocked: told again, which only repeats it
    }
  },
  set: (what: string) => {
    try {
      localStorage.setItem(RECORDED_KEY, what);
    } catch {
      /* as above */
    }
  },
};

/**
 * Has the server keep the answer of a signed-in person, once per answer. An
 * answer given before signing in is recorded at the sign-in; a visitor's is
 * not, since that would take an identity we do not have. One that could not be
 * sent is tried again with the next page load.
 */
export async function recordConsent(userId: string | null): Promise<void> {
  const { choice } = trackingConsent.get();
  if (!userId || !choice) return;
  const what = `${userId} ${choice} ${NOTICE}`;
  if (recorded.get() === what) return;
  try {
    await recordTrackingConsent(choice, NOTICE);
    recorded.set(what);
  } catch (err) {
    reportError(err, 'background');
  }
}
