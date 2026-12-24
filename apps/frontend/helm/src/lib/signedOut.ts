/**
 * A sign-out the server has not confirmed yet. Its refresh cookie, which
 * script cannot delete, would sign the same person in again on the next
 * reload, so the browser remembers it until the server was told or somebody
 * signs in.
 */
const KEY = 'signed_out';

export const signedOut = {
  pending(): boolean {
    try {
      return localStorage.getItem(KEY) !== null;
    } catch {
      return false;
    }
  },
  set(pending: boolean): void {
    try {
      if (pending) localStorage.setItem(KEY, '1');
      else localStorage.removeItem(KEY);
    } catch {
      // Storage is blocked: a sign-out that failed cannot be remembered.
    }
  },
};
