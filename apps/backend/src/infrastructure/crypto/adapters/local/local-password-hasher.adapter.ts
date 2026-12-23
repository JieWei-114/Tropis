import { randomBytes } from 'crypto';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import * as bcrypt from 'bcrypt';
import type {
  PasswordCheck,
  PasswordHasherPort,
} from '../../password-hasher.port';

/**
 * OWASP's first choice for argon2id: 19 MiB, 2 passes, 1 lane. The library
 * defaults to argon2id, version 0x13. Raise the numbers as hardware gets
 * faster; stored hashes follow as their owners sign in.
 */
export const ARGON2_PARAMS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

const CURRENT = `$argon2id$v=19$m=${ARGON2_PARAMS.memoryCost},t=${ARGON2_PARAMS.timeCost},p=${ARGON2_PARAMS.parallelism}$`;

const INVALID: PasswordCheck = { valid: false, needsRehash: false };

/** Hashes in this process, on the native module's worker threads. */
export class LocalPasswordHasher implements PasswordHasherPort {
  /** A hash of nothing anyone knows, for accounts that have none. */
  private decoy?: Promise<string>;

  hash(password: string): Promise<string> {
    return argon2Hash(password, ARGON2_PARAMS);
  }

  async verify(password: string, hash: string | null): Promise<PasswordCheck> {
    if (!hash) {
      this.decoy ??= this.hash(randomBytes(32).toString('hex'));
      await argon2Verify(await this.decoy, password);
      return INVALID;
    }
    // Hashes from before argon2id.
    if (/^\$2[aby]\$/.test(hash)) {
      const valid = await bcrypt.compare(password, hash);
      return { valid, needsRehash: valid };
    }
    const valid = await argon2Verify(hash, password);
    return { valid, needsRehash: valid && !hash.startsWith(CURRENT) };
  }
}
