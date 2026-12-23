import type { KeyObject } from 'crypto';
import { importJWK, jwtVerify, SignJWT, type KeyLike } from 'jose';
import type {
  AccessTokenClaims,
  PublicTokenKey,
  TokenClaims,
  TokenKeysPort,
  TokenSignerPort,
} from '../../token.port';
import { privateKeyFrom, publicKeyOf, publicTokenKey } from './ed25519-keys';

const ISSUER = 'tropis';
/**
 * Marks the JWT as an access token (RFC 9068), so another kind of JWT this
 * key may sign one day is not accepted as one.
 */
const TYPE = 'at+jwt';

/** Signs in this process with JWT_PRIVATE_KEY. */
export class LocalTokenSigner implements TokenSignerPort {
  private readonly key: KeyObject;
  private readonly kid: string;

  constructor(seed: string) {
    this.key = privateKeyFrom(seed);
    this.kid = publicTokenKey(publicKeyOf(this.key)).kid;
  }

  sign(claims: AccessTokenClaims, ttlSeconds: number): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ ...claims })
      .setProtectedHeader({ alg: 'EdDSA', typ: TYPE, kid: this.kid })
      .setIssuer(ISSUER)
      .setIssuedAt(now)
      .setExpirationTime(now + ttlSeconds)
      .sign(this.key);
  }
}

/** Verifies with a fixed set of public keys. */
export class LocalTokenKeys implements TokenKeysPort {
  private readonly published: PublicTokenKey[];
  private readonly byKid = new Map<string, Promise<KeyLike | Uint8Array>>();

  constructor(publicKeys: readonly string[]) {
    if (publicKeys.length === 0) {
      throw new Error(
        'No key to verify access tokens with: set JWT_PUBLIC_KEYS (or JWT_PRIVATE_KEY, in the role that signs)',
      );
    }
    this.published = [...new Set(publicKeys)].map(publicTokenKey);
    for (const key of this.published) {
      this.byKid.set(key.kid, importJWK({ ...key }, 'EdDSA'));
    }
  }

  async verify(token: string): Promise<TokenClaims> {
    const { payload } = await jwtVerify(
      token,
      ({ kid }) => {
        const key = kid === undefined ? undefined : this.byKid.get(kid);
        if (!key) throw new Error('Token signed with an unknown key');
        return key;
      },
      // The algorithm is fixed here, never taken from the token's header.
      { algorithms: ['EdDSA'], issuer: ISSUER, typ: TYPE },
    );
    return payload;
  }

  jwks(): Promise<{ keys: PublicTokenKey[] }> {
    return Promise.resolve({ keys: this.published });
  }
}

/** The keys a role verifies with: JWT_PUBLIC_KEYS, plus its own private key's. */
export function verificationKeys(
  privateKey: string | undefined,
  publicKeys: string | undefined,
): string[] {
  const listed = (publicKeys ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  return privateKey
    ? [publicKeyOf(privateKeyFrom(privateKey)), ...listed]
    : listed;
}
