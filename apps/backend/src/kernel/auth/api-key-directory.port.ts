import type { TenantId } from '../keyspace';

export const API_KEY_DIRECTORY = Symbol('API_KEY_DIRECTORY');

/** What a partner key may call; a signed route names the one it needs. */
export const API_KEY_SCOPES = ['tracking:write'] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** A partner API key, as far as checking a signed request needs it. */
export interface ApiKeyRecord {
  id: string;
  /** The tenant a request signed with it acts for. */
  tenantId: TenantId;
  scopes: readonly string[];
  /** Its secret, encrypted by the holder of the keys (REQUEST_SIGNATURES). */
  sealedSecret: string;
  /** Its own quota; absent: RATE_LIMIT_API_KEY. */
  requestsPerMinute?: number;
  expiresAt?: Date;
  revokedAt?: Date;
  lastUsedAt?: Date;
}

/** Why a key no longer works, or that it does. */
export type ApiKeyStatus = 'active' | 'expired' | 'revoked';

export function apiKeyStatus(
  key: Pick<ApiKeyRecord, 'expiresAt' | 'revokedAt'>,
  now = new Date(),
): ApiKeyStatus {
  if (key.revokedAt) return 'revoked';
  return key.expiresAt && key.expiresAt <= now ? 'expired' : 'active';
}

/**
 * The registry of partner API keys, for the signature guard. Implemented by
 * ApiKeyService; read from the store on every signed request, never cached,
 * so a revoked key stops at once.
 */
export interface ApiKeyDirectory {
  find(keyId: string): Promise<ApiKeyRecord | null>;
  /** Notes that the key was used, about once an hour. Never throws. */
  recordUse(key: ApiKeyRecord): Promise<void>;
}
