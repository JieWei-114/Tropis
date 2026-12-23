import { getToken } from './api';

/**
 * The signed-in user's id, read from the access token's `sub`.
 *
 * Reading a JWT in the browser only decodes it: the signature is not checked,
 * so the id decides what the UI shows ("is this my own account?"), never what
 * the user may do. A token that does not decode reads as nobody.
 */
export function sessionUserId(): string | null {
  const token = getToken();
  if (!token) return null;
  try {
    const payload = token.split('.')[1];
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const { sub } = JSON.parse(json) as { sub?: unknown };
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}
