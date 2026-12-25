/**
 * ZUSTAND — Auth Store
 *
 * Global auth state. Any component can read/write without prop-drilling.
 *
 * The access token lives in the SDK's in-memory store and only there: this
 * store keeps whether someone is signed in, not the token, so the credential
 * never shows up in devtools or a state dump. A reload restores the session
 * through the httpOnly refresh cookie (`restore`), a failed refresh anywhere
 * clears the SDK token and so signs the console out here, and a logout or a
 * sign-in in another tab reaches this one over the SDK's BroadcastChannel.
 */

import { create } from 'zustand';
import { NetworkError, SecureStoreError } from '@tropis/sdk';
import { devtools } from 'zustand/middleware';
import {
  getToken,
  getUserId,
  setToken,
  onTokenChange,
  restoreSession,
  logout as apiLogout,
} from '../../lib/api';
import { clearRuntimeCaches } from '../../lib/caches';
import { recordConsent } from '../../lib/consentRecord';
import { signedOut } from '../../lib/signedOut';
import { tracker, trackingConsent } from '../../lib/tracking';
import { queryClient } from '../tanstack/queryClient';
import { useToastStore } from './toastStore';

interface AuthState {
  // ── State ──────────────────────────────────────────
  authed: boolean;
  /** True until the start-up session restore has answered. */
  restoring: boolean;
  /**
   * The restore could not reach the server and is waiting to try again. The
   * session may well be valid, so this is not a sign-out.
   */
  unreachable: boolean;
  /**
   * Who is signed in, read from the access token each time it changes. Kept here rather than decoded on demand: the SDK drops
   * an expired token (getToken() is null after ~15 min idle), but the person
   * at the screen is still the same, and "is this my own account?" must not
   * flip with it. What they may do is server data (useCan).
   */
  userId: string | null;

  // ── Actions ────────────────────────────────────────
  login: (token: string) => void;
  logout: () => Promise<void>;
  /** Restores the session from the refresh cookie; runs once on start. */
  restore: () => Promise<void>;
}

export const useAuthStore = create<AuthState>()(
  devtools(
    (set, get) => ({
      authed: !!getToken(),
      restoring: true,
      unreachable: false,
      userId: null,

      login: (token) => {
        signedOut.set(false);
        setToken(token);
        set({ authed: true, restoring: false }, false, 'auth/login');
      },

      logout: async () => {
        // Clear local state first so the UI never sits on a signed-in screen
        // waiting for the network, then revoke server-side.
        set({ authed: false }, false, 'auth/logout');
        signedOut.set(true);
        void clearRuntimeCaches();
        await tellServer();
      },

      restore: async () => {
        if (!get().restoring) return;
        // Responses an older service worker cached must not survive.
        void clearRuntimeCaches();
        if (signedOut.pending()) {
          set({ authed: false, restoring: false }, false, 'auth/signedOut');
          await tellServer();
          return;
        }
        try {
          for (let attempt = 0; ; attempt++) {
            try {
              await restoreSession();
              break;
            } catch (err) {
              if (err instanceof SecureStoreError) {
                // Locked for a moment, or for good. The login form comes then:
                // a new sign-in overwrites what cannot be read.
                if (attempt >= STORE_RETRIES) break;
              } else if (err instanceof NetworkError) {
                set({ unreachable: true }, false, 'auth/unreachable');
              } else throw err;
              await untilRetry(attempt);
            }
          }
        } finally {
          set(
            { authed: !!getToken(), restoring: false, unreachable: false },
            false,
            'auth/restore',
          );
        }
      },
    }),
    // Devtools only in development: even without the token, a production
    // build should not hand its state to any extension that asks.
    { name: 'AuthStore', enabled: import.meta.env.DEV },
  ),
);

/** How often a device's secure store is asked again: for about 7 s. */
const STORE_RETRIES = 3;

/**
 * Has the server end the session of someone who signed out here, and tries
 * again until it has or somebody signs in. Until then their refresh cookie is
 * valid, and a reload does not use it (lib/signedOut.ts).
 */
async function tellServer(attempt = 0): Promise<void> {
  // Somebody signed in since, here or in another tab: theirs is the session.
  if (!signedOut.pending()) return;
  try {
    await apiLogout();
    signedOut.set(false);
  } catch {
    void untilRetry(attempt).then(() => tellServer(attempt + 1));
  }
}

/**
 * Resolves when it is time to try again: as soon as the browser is back
 * online, or after a backoff (1 s, 2 s, 4 s … capped at 30 s) in case it
 * never says so.
 */
function untilRetry(attempt: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      resolve();
    };
    const timer = setTimeout(done, Math.min(30_000, 1000 * 2 ** attempt));
    window.addEventListener('online', done);
  });
}

let signedInAs: string | null = null;

/**
 * Every sign-in and sign-out passes through here, whatever caused it: the
 * login form, OAuth, a reload restoring the session, a refresh, a refresh
 * that failed, a logout in another tab. So this is where the session's side
 * effects live, once:
 * - a different user (or nobody) now: drop the previous user's cached data
 *   and messages, so the next person on this tab never sees them, and reset
 *   tracking, so their events are not tied to the previous user. What is on
 *   screen starts anew too: the Shell is keyed by the user (app/Root.tsx);
 * - someone signed in: tie tracking to their user id (never the email), and
 *   have their answer to the tracking question kept.
 * A refresh for the same user changes neither.
 */
function onSessionChange(token: string | null): void {
  const userId = token ? getUserId() : null;
  useAuthStore.setState({ authed: !!token, userId }, false, 'auth/tokenChange');
  if (userId === signedInAs) return;
  if (signedInAs !== null) {
    queryClient.clear();
    useToastStore.getState().clear();
    tracker.reset();
  }
  signedInAs = userId;
  if (userId) {
    tracker.identify(userId);
    void recordConsent(userId);
  }
}

onSessionChange(getToken());
onTokenChange(onSessionChange);
trackingConsent.subscribe(() => void recordConsent(signedInAs));
