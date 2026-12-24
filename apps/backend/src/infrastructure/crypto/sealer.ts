import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  type KeyObject,
} from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const SEALED_PREFIX = 'v1.';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface Opened {
  plaintext: Buffer;
  /** The key before the last rotation had sealed it. */
  byPrevious: boolean;
}

/**
 * Seals small values with AES-256-GCM: whoever has no key can neither read
 * one nor change it unnoticed.
 *
 * Every value is bound to a context (GCM's associated data) that says what it
 * is and whose. The context is not secret and not stored: whoever opens the
 * value states it again, so one copied to another record, another tenant or
 * another use does not open.
 *
 * Byte for byte what the keys service does (services/rust/keys/src/domain/
 * sealer.rs); the conformance suite opens with one what the other sealed.
 */
export class Sealer {
  constructor(
    private readonly current: Buffer | KeyObject,
    private readonly previous?: Buffer | KeyObject,
  ) {}

  seal(context: string, plaintext: Uint8Array): string {
    // A nonce must never repeat under one key; random, it is safe for about
    // four billion values.
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.current, nonce);
    cipher.setAAD(Buffer.from(context));
    const sealed = Buffer.concat([
      nonce,
      cipher.update(plaintext),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return SEALED_PREFIX + sealed.toString('base64url');
  }

  /** Null when it was not sealed for this context by a key held here. */
  open(context: string, sealed: string): Opened | null {
    if (!sealed.startsWith(SEALED_PREFIX)) return null;
    const raw = Buffer.from(sealed.slice(SEALED_PREFIX.length), 'base64url');
    if (raw.length < NONCE_BYTES + TAG_BYTES) return null;
    for (const key of [this.current, this.previous]) {
      if (!key) continue;
      const plaintext = decrypt(key, context, raw);
      if (plaintext) return { plaintext, byPrevious: key === this.previous };
    }
    return null;
  }
}

function decrypt(
  key: Buffer | KeyObject,
  context: string,
  raw: Buffer,
): Buffer | null {
  const decipher = createDecipheriv(
    ALGORITHM,
    key,
    raw.subarray(0, NONCE_BYTES),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(raw.subarray(-TAG_BYTES));
  try {
    return Buffer.concat([
      decipher.update(raw.subarray(NONCE_BYTES, -TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    // Not this key's, another context, or altered: the tag did not match.
    // The caller answers for a value that does not open.
    return null;
  }
}

/** What a value is (`tropis/<use>/v1`), whose tenant's, and which one. */
export const sealContext = (use: string, tenantId: string, id: string) =>
  `${use}\0${tenantId}\0${id}`;

/** The sealer of a configured key, and of the one before its last rotation. */
export function configuredSealer(
  current: string,
  previous?: string,
  name = 'API_KEY_SEAL_KEY',
): Sealer {
  const key = (text: string) => {
    const bytes = Buffer.from(text, 'base64url');
    if (bytes.length !== 32) {
      throw new Error(`${name} must be 32 bytes, base64url`);
    }
    return bytes;
  };
  return new Sealer(key(current), previous ? key(previous) : undefined);
}
