import type { TenantId } from '../../kernel/keyspace';
import type { HealthCheckable } from '../capability';

/**
 * Partner request signatures (docs/api-conventions.md):
 *
 *   canonical = METHOD \n PATH \n timestamp \n nonce \n SHA256(body) hex
 *   signature = hex(HMAC-SHA256(secret, canonical))
 *
 * The registry (foundation/api-keys) stores each partner's secret sealed;
 * only the implementation can open one, and it does so to check a signature,
 * never to hand it back. There is no method to sign: the backend only
 * receives such requests, and one that signed would let any caller act as
 * any partner. Nonce replay protection stays with the caller (dedup).
 */
export const REQUEST_SIGNATURES = Symbol('REQUEST_SIGNATURES');

export interface SignedRequest {
  method: string;
  /** Full request path including the global prefix and query string. */
  path: string;
  /** Unix seconds, exactly as sent in X-Timestamp. */
  timestamp: string;
  nonce: string;
  /** Exact raw request bytes; empty for no body. */
  body: Buffer;
  keyId: string;
}

/** The registered key a request claims to be signed with. */
export interface SigningKeyRef {
  tenantId: TenantId;
  sealedSecret: string;
}

/** A new key's secret: for the partner, once, and as the registry stores it. */
export interface IssuedApiKeySecret {
  secret: string;
  sealedSecret: string;
}

export interface RequestSignaturesPort extends HealthCheckable {
  /** Makes the secret of a new key, sealed for this tenant and key id only. */
  issueSecret(tenantId: TenantId, keyId: string): Promise<IssuedApiKeySecret>;
  /**
   * Resolves when `request` was signed with the key's secret. Throws
   * SIGNATURE_INVALID (constant-time comparison), or API_KEY_UNKNOWN when
   * the sealed secret does not open for this tenant and key id; an
   * implementation that checks the clock itself may also throw
   * SIGNATURE_EXPIRED.
   */
  verify(
    request: SignedRequest,
    signature: string,
    key: SigningKeyRef,
  ): Promise<void>;
}
