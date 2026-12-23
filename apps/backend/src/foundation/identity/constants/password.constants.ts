/**
 * Single source of truth for the password floor, enforced by
 * CredentialsService so it applies to every transport: class-validator DTOs
 * only run on the REST route, and a rule there alone would let an RPC caller
 * set a password the login endpoint then rejects.
 */
export const PASSWORD_MIN_LENGTH = 8;

/** Bounds the work one request can ask of the password hasher. */
export const PASSWORD_MAX_LENGTH = 128;
