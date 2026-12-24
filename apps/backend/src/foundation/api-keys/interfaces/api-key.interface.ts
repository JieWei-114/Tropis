import type {
  ApiKeyScope,
  ApiKeyStatus,
} from '../../../kernel/auth/api-key-directory.port';

/** A key as its tenant's admins see it: no secret, sealed or not. */
export interface IApiKey {
  id: string;
  name: string;
  scopes: string[];
  status: ApiKeyStatus;
  /** Absent: the deployment's default. */
  requestsPerMinute?: number;
  createdBy: string;
  createdAt: Date;
  expiresAt?: Date;
  revokedAt?: Date;
  lastUsedAt?: Date;
  replacedBy?: string;
}

/** A new key and its secret, which exists here only and is never stored. */
export interface IIssuedApiKey {
  key: IApiKey;
  secret: string;
}

export interface INewApiKey {
  name: string;
  scopes: ApiKeyScope[];
  /** Absent: never expires. */
  expiresInDays?: number;
  /** Absent: the deployment's default (RATE_LIMIT_API_KEY). */
  requestsPerMinute?: number;
}
