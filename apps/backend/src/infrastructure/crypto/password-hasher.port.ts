/**
 * Password hashing: one-way, salted and deliberately slow, so a stolen
 * database does not give the passwords back. Not a general hash (use keyed
 * HMAC to look something up) and not encryption (nothing decrypts it).
 *
 * argon2id is the algorithm: it costs memory as well as time, which takes
 * away most of the advantage GPUs have over bcrypt. A hash names its own
 * algorithm and parameters (`$argon2id$v=19$m=…`, `$2b$12$…`), so hashes of
 * different ages verify side by side and the caller replaces an old one the
 * next time its owner signs in, the only moment the password is known.
 */
export const PASSWORD_HASHER = Symbol('PASSWORD_HASHER');

export interface PasswordCheck {
  valid: boolean;
  /** Valid, but made with an older algorithm or cheaper parameters. */
  needsRehash: boolean;
}

export interface PasswordHasherPort {
  hash(password: string): Promise<string>;
  /**
   * Checks a password. Pass null when there is no hash (no such account, or
   * one that signs in through a provider): the same work is done and the
   * answer is invalid, so the response time does not tell which accounts
   * exist.
   */
  verify(password: string, hash: string | null): Promise<PasswordCheck>;
}
