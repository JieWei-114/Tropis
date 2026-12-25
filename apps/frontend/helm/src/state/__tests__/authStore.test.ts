import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const state = vi.hoisted(() => ({
  token: null as string | null,
  listeners: [] as Array<(t: string | null) => void>,
}));
const consent = vi.hoisted(() => {
  const listeners: Array<() => void> = [];
  let choice: 'granted' | 'denied' | null = null;
  return {
    get: () => ({ choice }),
    subscribe: (l: () => void) => listeners.push(l),
    choose(next: typeof choice) {
      choice = next;
      for (const l of listeners) l();
    },
  };
});
const tracker = vi.hoisted(() => ({ identify: vi.fn(), reset: vi.fn() }));
// Token → user id, standing in for decoding the JWT's `sub`.
const subOf = vi.hoisted(
  () => (token: string | null) => (token ? token.split(':')[0] : null),
);

vi.mock('../../lib/api', () => ({
  getToken: vi.fn(() => state.token),
  getUserId: () => subOf(state.token),
  setToken: vi.fn((t: string) => {
    state.token = t;
  }),
  onTokenChange: vi.fn((l: (t: string | null) => void) => {
    state.listeners.push(l);
    return () => undefined;
  }),
  restoreSession: vi.fn(),
  recordTrackingConsent: vi.fn(() => Promise.resolve()),
  logout: vi.fn(() => {
    state.token = null;
    return Promise.resolve();
  }),
}));
vi.mock('../../lib/caches', () => ({ clearRuntimeCaches: vi.fn() }));
vi.mock('../../lib/tracking', () => ({ tracker, trackingConsent: consent }));

import { ApiRequestError, NetworkError, SecureStoreError } from '@tropis/sdk';
import * as api from '../../lib/api';
import * as caches from '../../lib/caches';
import { queryClient } from '../tanstack/queryClient';
import { useAuthStore } from '../zustand/authStore';
import { useToastStore } from '../zustand/toastStore';

/** What the SDK does on every token change: store it, then notify. */
function tokenChanges(token: string | null): void {
  state.token = token;
  for (const l of state.listeners) l(token);
}

describe('authStore', () => {
  beforeEach(() => {
    // Each case starts signed out, whoever the previous one left signed in.
    tokenChanges(null);
    tracker.identify.mockClear();
    tracker.reset.mockClear();
  });

  it('starts restoring, then signs in from the refresh cookie', async () => {
    expect(useAuthStore.getState().restoring).toBe(true);
    (api.restoreSession as Mock).mockImplementation(() => {
      state.token = 'u1:restored';
      return Promise.resolve(true);
    });

    await useAuthStore.getState().restore();

    expect(useAuthStore.getState()).toMatchObject({
      restoring: false,
      authed: true,
    });
  });

  // Reproduces the gap: starting offline read as "no session" and showed the
  // login screen although the session was valid.
  it('keeps waiting, not signing out, while the server cannot be reached', async () => {
    useAuthStore.setState({ restoring: true });
    (api.restoreSession as Mock)
      .mockRejectedValueOnce(new NetworkError('offline'))
      .mockImplementationOnce(() => {
        state.token = 'u1:restored';
        return Promise.resolve(true);
      });

    const restoring = useAuthStore.getState().restore();
    await vi.waitFor(() =>
      expect(useAuthStore.getState().unreachable).toBe(true),
    );
    expect(useAuthStore.getState()).toMatchObject({
      restoring: true,
      authed: false,
    });

    window.dispatchEvent(new Event('online'));
    await restoring;
    expect(useAuthStore.getState()).toMatchObject({
      restoring: false,
      unreachable: false,
      authed: true,
    });
  });

  // Reproduces the gap: the store copied the access token, and devtools
  // showed it, production builds included.
  it('keeps whether someone is signed in, never the token', () => {
    tokenChanges('u1:secret-token');
    expect(JSON.stringify(useAuthStore.getState())).not.toContain(
      'secret-token',
    );
  });

  // Reproduces the gap: tracking was identified only by the login form, with
  // the email, so a reload or OAuth sign-in left events without a user.
  it('identifies tracking by user id on any sign-in', () => {
    tokenChanges('u7:oauth-token');
    expect(tracker.identify).toHaveBeenCalledWith('u7');
  });

  // Reproduces the gap: signing out left the previous user's lists in the
  // query cache and their id on the next person's events.
  it('drops the previous user’s data and tracking identity on sign-out', () => {
    tokenChanges('u1:token');
    queryClient.setQueryData(['users', 'list'], [{ id: 'u2' }]);

    tokenChanges(null); // a failed refresh, or a logout in another tab

    expect(useAuthStore.getState().authed).toBe(false);
    expect(queryClient.getQueryData(['users', 'list'])).toBeUndefined();
    expect(tracker.reset).toHaveBeenCalledTimes(1);
  });

  // Reproduces the gap: "is this my own account?" decoded the token on
  // demand, and the SDK drops an expired token, so after ~15 min idle the
  // self-edit form lost its current-password field.
  it('still knows who is signed in after the token expires unannounced', () => {
    tokenChanges('u1:token');
    state.token = null; // getToken() after expiry: no change event fires
    expect(useAuthStore.getState()).toMatchObject({
      userId: 'u1',
      authed: true,
    });
  });

  it('keeps the cache when a refresh renews the same user’s token', () => {
    tokenChanges('u1:old');
    queryClient.setQueryData(['users', 'list'], [{ id: 'u2' }]);
    tokenChanges('u1:new');
    expect(queryClient.getQueryData(['users', 'list'])).toEqual([{ id: 'u2' }]);
    expect(tracker.reset).not.toHaveBeenCalled();
  });

  it('clears the runtime caches on logout', async () => {
    tokenChanges('u1:token');
    await useAuthStore.getState().logout();
    tokenChanges(null); // the SDK's logout clears the token
    expect(api.logout).toHaveBeenCalled();
    expect(caches.clearRuntimeCaches).toHaveBeenCalled();
    expect(useAuthStore.getState().authed).toBe(false);
    expect(tracker.reset).toHaveBeenCalled();
  });

  // Reproduces the gap: a logout that did not reach the server left the
  // refresh cookie valid, and the next reload signed the same person in.
  it('stays signed out after a logout the server did not hear of', async () => {
    tokenChanges('u1:token');
    const { login, logout, restore } = useAuthStore.getState();
    vi.mocked(api.logout).mockRejectedValueOnce(new NetworkError('offline'));
    await logout();

    vi.mocked(api.restoreSession).mockClear();
    vi.mocked(api.logout).mockClear();
    useAuthStore.setState({ restoring: true }); // a reload, online again
    await restore();
    expect(api.restoreSession).not.toHaveBeenCalled();
    expect(api.logout).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState()).toMatchObject({
      authed: false,
      restoring: false,
    });

    // Told by now, or signed in again: a reload restores as ever.
    login('u1:new');
    useAuthStore.setState({ restoring: true });
    await restore();
    expect(api.restoreSession).toHaveBeenCalledTimes(1);
  });

  // Reproduces the gap: after a 5xx it was tried again only when the browser
  // came back online, which it had never left.
  it('tells the server of a logout again until it answers, or somebody signs in', async () => {
    vi.useFakeTimers();
    try {
      const told = vi.mocked(api.logout);
      const { login, logout } = useAuthStore.getState();
      const down = new ApiRequestError(503);
      told.mockClear();
      told.mockRejectedValueOnce(down).mockRejectedValueOnce(down);
      await logout();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(told).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(told).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(told).toHaveBeenCalledTimes(3);

      told.mockRejectedValueOnce(down);
      await logout();
      login('u2:token');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(told).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  // A keychain that stays unreadable must not keep somebody from signing in.
  it('offers the login form when the secure store stays unreadable', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(api.restoreSession).mockReset();
      vi.mocked(api.restoreSession).mockRejectedValue(new SecureStoreError());
      useAuthStore.setState({ restoring: true });
      const restoring = useAuthStore.getState().restore();
      await vi.advanceTimersByTimeAsync(6_900);
      expect(useAuthStore.getState()).toMatchObject({
        restoring: true,
        unreachable: false, // that would say it is the server
      });
      await vi.advanceTimersByTimeAsync(200);
      await restoring;
      expect(useAuthStore.getState()).toMatchObject({
        restoring: false,
        authed: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not show one person’s messages to the next', () => {
    tokenChanges('u1:token');
    useToastStore.getState().push({ type: 'success', title: 'Saved' });
    tokenChanges(null);
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('has an answer to the tracking question kept once per person', async () => {
    const record = vi.mocked(api.recordTrackingConsent);
    localStorage.clear();
    consent.choose('denied');
    expect(record).not.toHaveBeenCalled(); // a visitor has no identity

    record.mockRejectedValueOnce(new Error('offline'));
    tokenChanges('u1:a');
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1));
    tokenChanges(null);
    tokenChanges('u1:b'); // not kept the first time, so once more
    await vi.waitFor(() => expect(localStorage).toHaveLength(1));
    tokenChanges(null);
    tokenChanges('u1:c');
    consent.choose('granted');
    tokenChanges('u2:a');

    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(4));
    expect(record.mock.calls.map(([choice]) => choice)).toEqual([
      'denied',
      'denied',
      'granted',
      'granted',
    ]);
  });
});
