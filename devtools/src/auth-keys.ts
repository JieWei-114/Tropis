/**
 * Prints a new set of session keys, as environment lines for apps/backend/.env
 * or Vault. JWT_PUBLIC_KEYS is the public half of JWT_PRIVATE_KEY and is safe
 * to share; the others are secrets.
 *
 * Run: `make auth-keys`
 */
import { generateKeyPairSync, randomBytes } from 'crypto';

const { privateKey } = generateKeyPairSync('ed25519');
const { d, x } = privateKey.export({ format: 'jwk' });

console.log(`JWT_PRIVATE_KEY=${d}`);
console.log(`JWT_PUBLIC_KEYS=${x}`);
console.log(`AUTH_HMAC_KEY=${randomBytes(32).toString('base64url')}`);
console.log(`API_KEY_SEAL_KEY=${randomBytes(32).toString('base64url')}`);
console.log(`USER_DATA_KEY=${randomBytes(32).toString('base64url')}`);
