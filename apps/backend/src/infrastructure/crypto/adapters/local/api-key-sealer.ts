import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import type { TenantId } from '../../../../kernel/keyspace';
import type { IssuedApiKeySecret } from '../../request-signatures.port';

const ALGORITHM = 'aes-256-gcm';
const SECRET_PREFIX = 'tropis_sk_';
const SEALED_PREFIX = 'v1.';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Makes and seals partner API key secrets, byte for byte as the keys service
 * does (services/rust/keys/src/domain/api_key.rs says why they are sealed
 * and what binds one to its tenant); the conformance suite opens with one
 * what the other sealed.
 */
export class ApiKeySealer {
  /** The key that seals first, then the one before the last rotation. */
  private readonly keys: Buffer[];

  constructor(current: string, previous?: string) {
    this.keys = [current, ...(previous ? [previous] : [])].map((key) => {
      const bytes = Buffer.from(key, 'base64url');
      if (bytes.length !== 32) {
        throw new Error('API_KEY_SEAL_KEY must be 32 bytes, base64url');
      }
      return bytes;
    });
  }

  issue(tenantId: TenantId, keyId: string): IssuedApiKeySecret {
    const secret = SECRET_PREFIX + randomBytes(32).toString('base64url');
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.keys[0], nonce);
    cipher.setAAD(associatedData(tenantId, keyId));
    const sealed = Buffer.concat([
      nonce,
      cipher.update(secret, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return {
      secret,
      sealedSecret: SEALED_PREFIX + sealed.toString('base64url'),
    };
  }

  /** The secret, or null when it was not sealed for this tenant and key id. */
  open(tenantId: TenantId, keyId: string, sealedSecret: string): string | null {
    if (!sealedSecret.startsWith(SEALED_PREFIX)) return null;
    const raw = Buffer.from(
      sealedSecret.slice(SEALED_PREFIX.length),
      'base64url',
    );
    if (raw.length < NONCE_BYTES + TAG_BYTES) return null;
    for (const key of this.keys) {
      const decipher = createDecipheriv(
        ALGORITHM,
        key,
        raw.subarray(0, NONCE_BYTES),
        { authTagLength: TAG_BYTES },
      );
      decipher.setAAD(associatedData(tenantId, keyId));
      decipher.setAuthTag(raw.subarray(-TAG_BYTES));
      try {
        return Buffer.concat([
          decipher.update(raw.subarray(NONCE_BYTES, -TAG_BYTES)),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        // Not this key's, or altered: the tag did not match. The caller
        // refuses the request and logs it.
      }
    }
    return null;
  }
}

function associatedData(tenantId: string, keyId: string): Buffer {
  return Buffer.from(`tropis/api-key/v1\0${tenantId}\0${keyId}`);
}
