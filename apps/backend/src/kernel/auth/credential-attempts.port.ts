import type { TenantId } from '../keyspace';

export const CREDENTIAL_ATTEMPTS = Symbol('CREDENTIAL_ATTEMPTS');

/**
 * The login lockout around a password check: the login's own, and any other
 * (the current password on a self email or password change), so a guesser
 * holding a session cannot try passwords without counting toward the lockout.
 * Implemented by the auth module (LoginLockoutService).
 */
export interface CredentialAttempts {
  /**
   * Runs `check` and answers what it says. The attempt counts before the check
   * runs, so guesses sent at the same time cannot outrun the limit; a right
   * password, or a check that fails for an outage, is taken off again. Throws
   * AUTH_LOGIN_LOCKED, without running it, while the email (or email + ip) is
   * locked.
   */
  attempt(
    tenantId: TenantId,
    email: string,
    ip: string,
    check: () => Promise<boolean>,
  ): Promise<boolean>;
}
