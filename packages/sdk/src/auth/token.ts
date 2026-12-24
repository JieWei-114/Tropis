/**
 * Access-token store, in memory only. The token never touches
 * localStorage or sessionStorage, so script injected into the page cannot
 * read a token that outlives the tab; the session survives a reload through
 * the httpOnly refresh cookie instead (restoreSession in api.ts).
 *
 * Each client has its own store. One shared by the module would hand the
 * token of one user to a client made for another, e.g. in a server that
 * renders for many users at once, or in two tests in one process.
 */

export type TokenListener = (token: string | null) => void;

export interface TokenStore {
  /**
   * The current access token, or null when there is none or it has expired
   * (by its lifetime since it arrived, not by the device's date).
   * An expired token stays stored: the next call answers 401, the client
   * refreshes, and only a failed refresh clears it.
   */
  getToken: () => string | null;
  /**
   * Whose session it is, by the stored token's `sub`; an expired token still
   * answers, for the person has not changed. Decoded, not verified: it says
   * what to show ("is this my own account?"), never what the user may do.
   */
  getUserId: () => string | null;
  setToken: (token: string) => void;
  clearToken: () => void;
  /** Calls `listener` on every change of the stored token; returns the unsubscribe. */
  onTokenChange: (listener: TokenListener) => () => void;
}

export function createTokenStore(): TokenStore {
  let accessToken: string | null = null;
  let expiresAt = 0;
  const listeners = new Set<TokenListener>();

  const store = (token: string | null): void => {
    if (token === accessToken) return;
    accessToken = token;
    expiresAt = token ? expiryOf(token) : 0;
    for (const listener of listeners) {
      try {
        listener(token);
      } catch {
        /* a listener must not break the store */
      }
    }
  };

  return {
    getToken: () =>
      accessToken && Date.now() < expiresAt ? accessToken : null,
    getUserId() {
      const sub = accessToken && claimsOf(accessToken)?.sub;
      return typeof sub === 'string' ? sub : null;
    },
    setToken: store,
    clearToken: () => store(null),
    onTokenChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * When a token that arrived just now expires, on this device's clock.
 *
 * `exp` is a date on the server's clock, and a device's clock can be hours
 * off: compared directly, one that runs ahead sees every new token as already
 * expired and refreshes forever. The lifetime (`exp - iat`) is a difference of
 * two server times, so it is right whatever the device thinks the time is.
 */
function expiryOf(token: string): number {
  const claims = claimsOf(token);
  if (!claims) return 0;
  const { exp, iat } = claims;
  if (typeof exp !== 'number') return Infinity;
  return typeof iat === 'number' ? Date.now() + (exp - iat) * 1000 : exp * 1000;
}

/** A token's payload, or undefined when it is not a JWT. */
function claimsOf(token: string): Record<string, unknown> | undefined {
  try {
    const payload = token.split('.')[1] ?? '';
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** localStorage keys older SDK versions stored the tokens under. */
export const LEGACY_TOKEN_KEYS = ['token', 'refresh_token'] as const;

/** Removes tokens an older SDK version left in localStorage. */
export function clearLegacyTokens(): void {
  try {
    for (const key of LEGACY_TOKEN_KEYS)
      globalThis.localStorage?.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}
