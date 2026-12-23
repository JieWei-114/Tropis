/**
 * Access tokens as signed JWTs, split by who may do what: signing needs the
 * private key and only the role that signs people in has it (TOKEN_SIGNER);
 * verifying needs public keys only, which anyone may hold (TOKEN_KEYS).
 *
 * EdDSA over Ed25519, an asymmetric signature. With a shared secret (HS256)
 * every process that can check a token can also forge one; here a leaked
 * verifier leaks nothing.
 */
export const TOKEN_SIGNER = Symbol('TOKEN_SIGNER');
export const TOKEN_KEYS = Symbol('TOKEN_KEYS');

export type TokenClaims = Record<string, unknown>;

/** What an access token says. No roles: they are read on every call. */
export interface AccessTokenClaims {
  /** User id. */
  sub: string;
  email: string;
  tenantId: string;
  /** Unique per token; what a logout revokes. */
  jti: string;
  /** The member's tokenVersion; raising it ends every token before it. */
  tv: number;
}

/** One public key as published (RFC 7517, RFC 8037). */
export interface PublicTokenKey {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string;
  kid: string;
  alg: 'EdDSA';
  use: 'sig';
}

export interface TokenSignerPort {
  sign(claims: AccessTokenClaims, ttlSeconds: number): Promise<string>;
}

export interface TokenKeysPort {
  /** The claims of a genuine, unexpired token; rejects for any other. */
  verify(token: string): Promise<TokenClaims>;
  /**
   * The JWKS (GET /.well-known/jwks.json): every key a live token may be
   * signed with, the next one included, so a rotation is announced before it
   * happens.
   */
  jwks(): Promise<{ keys: PublicTokenKey[] }>;
}
