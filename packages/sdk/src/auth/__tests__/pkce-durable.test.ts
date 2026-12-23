import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginPkce, codeChallenge, takePkceVerifier } from '../pkce';
import type { SecureTokenStore } from '../session-store';

/** A secure store that outlives the process, like a mobile keystore. */
function durableStore(): SecureTokenStore & { value: string | null } {
  return {
    value: null,
    get() {
      return Promise.resolve(this.value);
    },
    set(v) {
      this.value = v;
      return Promise.resolve();
    },
    clear() {
      this.value = null;
      return Promise.resolve();
    },
  };
}

describe('PKCE verifier in a durable store', () => {
  afterEach(() => vi.useRealTimers());

  // Reproduces the gap: the verifier lived in sessionStorage only, so when
  // the OS killed the app during the browser sign-in, the callback found
  // none and failed with "not started in this tab".
  it('survives the app being restarted, and is used once', async () => {
    const store = durableStore();
    const challenge = await beginPkce(store);

    // A fresh process: nothing in memory or sessionStorage, only the store.
    const verifier = await takePkceVerifier(store);
    expect(verifier).not.toBeNull();
    expect(await codeChallenge(verifier!)).toBe(challenge);
    expect(await takePkceVerifier(store)).toBeNull();
  });

  it('does not hand out a verifier from an abandoned sign-in', async () => {
    vi.useFakeTimers();
    const store = durableStore();
    await beginPkce(store);
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect(await takePkceVerifier(store)).toBeNull();
    expect(store.value).toBeNull();
  });
});
