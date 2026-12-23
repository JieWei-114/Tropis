import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
} from 'crypto';
import type { PublicTokenKey } from '../../token.port';

/** PKCS#8 (RFC 8410) up to the 32 key bytes, which is all that varies. */
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

/** The private key from its 32 bytes, base64url (JWT_PRIVATE_KEY). */
export function privateKeyFrom(seed: string): KeyObject {
  const bytes = Buffer.from(seed, 'base64url');
  if (bytes.length !== 32) {
    throw new Error('JWT_PRIVATE_KEY must be 32 bytes, base64url');
  }
  return createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, bytes]),
    format: 'der',
    type: 'pkcs8',
  });
}

/** The public half of a private key, as JWT_PUBLIC_KEYS lists it. */
export function publicKeyOf(privateKey: KeyObject): string {
  return createPublicKey(privateKey).export({ format: 'jwk' }).x!;
}

/**
 * A public key as published. The kid is the key's own fingerprint (RFC 7638
 * thumbprint), so it needs no configuration and two keys never share one.
 */
export function publicTokenKey(x: string): PublicTokenKey {
  if (Buffer.from(x, 'base64url').length !== 32) {
    throw new Error('Each JWT_PUBLIC_KEYS entry must be 32 bytes, base64url');
  }
  const kid = createHash('sha256')
    .update(JSON.stringify({ crv: 'Ed25519', kty: 'OKP', x }))
    .digest('base64url');
  return { kty: 'OKP', crv: 'Ed25519', x, kid, alg: 'EdDSA', use: 'sig' };
}
