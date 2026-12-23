/**
 * Consent to behaviour tracking: whether the person at this browser may be
 * tracked, decided before anything is stored or sent.
 *
 * Reading or writing an id on someone's device needs their consent in the EU
 * and the UK (ePrivacy, GDPR) and an opt-out elsewhere, so the tracker asks
 * this gate first, every time:
 *   1. The browser says no (Global Privacy Control, or Do Not Track): no.
 *      It is the person's own standing answer, so nobody asks again.
 *   2. They chose here: that choice, kept in localStorage. Remembering a
 *      choice is needed to honour it, so storing it needs no consent.
 *   3. Neither: `untilChosen`. 'denied' (the default) is opt-in, right for
 *      the EU, the UK and wherever the region is not known; 'granted' is
 *      opt-out.
 */

export type ConsentChoice = 'granted' | 'denied';

export interface ConsentState {
  /** The answer that holds now. */
  allowed: boolean;
  /** What they chose here; null when they have not. */
  choice: ConsentChoice | null;
  /** The browser refuses for them, whatever was chosen here. */
  refusedByBrowser: boolean;
}

export interface TrackingConsent {
  /** The same object until something changes, as useSyncExternalStore needs. */
  get: () => ConsentState;
  choose(choice: ConsentChoice): void;
  /** Hears every change, one made in another tab too. */
  subscribe: (listener: () => void) => () => void;
}

const CONSENT_KEY = 'trk_consent';

function browserRefuses(): boolean {
  if (typeof navigator === 'undefined') return false;
  const n = navigator as Navigator & {
    globalPrivacyControl?: boolean;
    doNotTrack?: string | null;
  };
  return n.globalPrivacyControl === true || n.doNotTrack === '1';
}

const asChoice = (value: string | null): ConsentChoice | null =>
  value === 'granted' || value === 'denied' ? value : null;

function storedChoice(): ConsentChoice | null {
  try {
    return asChoice(globalThis.localStorage?.getItem(CONSENT_KEY) ?? null);
  } catch {
    return null; // storage blocked: not chosen
  }
}

export function createTrackingConsent(
  options: { untilChosen?: ConsentChoice } = {},
): TrackingConsent {
  const { untilChosen = 'denied' } = options;
  const listeners = new Set<() => void>();

  const stateFor = (choice: ConsentChoice | null): ConsentState => {
    const refusedByBrowser = browserRefuses();
    return {
      choice,
      refusedByBrowser,
      allowed: !refusedByBrowser && (choice ?? untilChosen) === 'granted',
    };
  };
  let state = stateFor(storedChoice());

  const update = (choice: ConsentChoice | null) => {
    if (choice === state.choice) return;
    state = stateFor(choice);
    for (const listener of [...listeners]) listener();
  };

  // Fires in the other tabs only. A null key is localStorage.clear().
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      if (e.key === CONSENT_KEY || e.key === null) update(storedChoice());
    });
  }

  return {
    get: () => state,
    choose(choice) {
      try {
        globalThis.localStorage?.setItem(CONSENT_KEY, choice);
      } catch {
        /* storage blocked: the choice holds for this page */
      }
      update(choice);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
