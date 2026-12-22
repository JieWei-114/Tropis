import { getToken } from './api';

/**
 * Claims of the signed-in user, read from the access token's payload.
 *
 * Reading a JWT in the browser only decodes it: the signature is not checked,
 * so these values decide what the UI shows, never what the user may do. The
 * server verifies the token and reads the roles fresh on every call. A token
 * that does not decode reads as no claims.
 */
interface SessionClaims {
  /** The user id (`sub`). */
  userId: string | null;
  roles: string[];
}

export function sessionClaims(): SessionClaims {
  const token = getToken();
  if (!token) return { userId: null, roles: [] };
  try {
    const payload = token.split('.')[1];
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const claims = JSON.parse(json) as { sub?: unknown; roles?: unknown };
    return {
      userId: typeof claims.sub === 'string' ? claims.sub : null,
      roles: Array.isArray(claims.roles) ? (claims.roles as string[]) : [],
    };
  } catch {
    return { userId: null, roles: [] };
  }
}
