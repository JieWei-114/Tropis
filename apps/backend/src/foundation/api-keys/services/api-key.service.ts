import { randomBytes } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import { toTenantId, type TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  apiKeyStatus,
  type ApiKeyDirectory,
  type ApiKeyRecord,
  type ApiKeyScope,
} from '../../../kernel/auth/api-key-directory.port';
import {
  REQUEST_SIGNATURES,
  type RequestSignaturesPort,
} from '../../../infrastructure/crypto/request-signatures.port';
import {
  DOCUMENTS,
  type DocumentsPort,
} from '../../../infrastructure/documents/documents.port';
import {
  API_KEYS_PER_TENANT_MAX,
  API_KEY_USE_RESOLUTION_MS,
} from '../constants/api-key.constants';
import type {
  IApiKey,
  IIssuedApiKey,
  INewApiKey,
} from '../interfaces/api-key.interface';
import { ApiKeyRepository } from '../repositories/api-key.repository';
import type { ApiKey } from '../schemas/api-key.schema';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function toView(key: ApiKey): IApiKey {
  return {
    id: key._id,
    name: key.name,
    scopes: key.scopes,
    status: apiKeyStatus(key),
    requestsPerMinute: key.requestsPerMinute,
    createdBy: key.createdBy,
    createdAt: key.createdAt,
    expiresAt: key.expiresAt,
    revokedAt: key.revokedAt,
    lastUsedAt: key.lastUsedAt,
    replacedBy: key.replacedBy,
  };
}

/**
 * The partner API keys of each tenant: issue, rotate, revoke, and the
 * lookup every signed request starts with.
 */
@Injectable()
export class ApiKeyService implements ApiKeyDirectory {
  private readonly logger = createLogger('api-keys');

  constructor(
    private readonly repo: ApiKeyRepository,
    @Inject(REQUEST_SIGNATURES)
    private readonly signatures: RequestSignaturesPort,
    @Inject(DOCUMENTS) private readonly documents: DocumentsPort,
  ) {}

  /** Every live key, and the latest of the ended ones, newest first. */
  async list(tenantId: TenantId): Promise<IApiKey[]> {
    const now = new Date();
    const [live, ended] = await Promise.all([
      this.repo.listLive(tenantId, now),
      this.repo.listEnded(tenantId, now, API_KEYS_PER_TENANT_MAX),
    ]);
    return [...live, ...ended]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(toView);
  }

  async create(
    tenantId: TenantId,
    input: INewApiKey,
    actorId: string,
  ): Promise<IIssuedApiKey> {
    const now = new Date();
    // Not exact under concurrent creates; it bounds the list, no more. A
    // rotation is not held to it: it ends one key for each it makes.
    if ((await this.repo.countLive(tenantId, now)) >= API_KEYS_PER_TENANT_MAX) {
      throw new AppError('CONFLICT', {
        detail: `A tenant holds at most ${API_KEYS_PER_TENANT_MAX} API keys`,
      });
    }
    const { doc, secret } = await this.newKey(tenantId, actorId, now, {
      name: input.name,
      scopes: [...new Set(input.scopes)],
      requestsPerMinute: input.requestsPerMinute,
      expiresAt: input.expiresInDays
        ? new Date(now.getTime() + input.expiresInDays * DAY_MS)
        : undefined,
    });
    const key = await this.repo.create(tenantId, doc);
    this.logger.info('issued', 'API key issued', {
      'api_key.id': key._id,
      'api_key.scopes': key.scopes.join(','),
      'tenant.id': tenantId,
      'user.id': actorId,
    });
    return { key: toView(key), secret };
  }

  /**
   * A successor with the same name, scopes, quota and lifetime. The old key then
   * ends after the overlap, or at its own expiry when that comes first.
   */
  async rotate(
    tenantId: TenantId,
    id: string,
    overlapHours: number,
    actorId: string,
  ): Promise<IIssuedApiKey> {
    const old = await this.repo.findOwn(tenantId, id);
    if (!old) throw new AppError('NOT_FOUND', { detail: 'No such API key' });
    const now = new Date();
    const lifetime = old.expiresAt
      ? old.expiresAt.getTime() - old.createdAt.getTime()
      : undefined;
    const { doc, secret } = await this.newKey(tenantId, actorId, now, {
      name: old.name,
      scopes: old.scopes,
      requestsPerMinute: old.requestsPerMinute,
      expiresAt: lifetime ? new Date(now.getTime() + lifetime) : undefined,
    });
    const end = new Date(now.getTime() + overlapHours * HOUR_MS);
    const oldEnds = old.expiresAt && old.expiresAt < end ? old.expiresAt : end;

    const key = await this.documents.withTransaction(async (tx) => {
      if (!(await this.repo.replace(tenantId, id, doc._id, oldEnds, now, tx))) {
        throw new AppError('CONFLICT', {
          detail: 'Only an active key that was not rotated yet can be rotated',
        });
      }
      return this.repo.create(tenantId, doc, tx);
    });
    this.logger.info('rotated', 'API key rotated', {
      'api_key.id': id,
      'api_key.successor': key._id,
      'api_key.old_ends': oldEnds.toISOString(),
      'tenant.id': tenantId,
      'user.id': actorId,
    });
    return { key: toView(key), secret };
  }

  async revoke(
    tenantId: TenantId,
    id: string,
    actorId: string,
  ): Promise<IApiKey> {
    const key = await this.repo.revoke(tenantId, id, new Date());
    if (!key) throw new AppError('NOT_FOUND', { detail: 'No such API key' });
    this.logger.info('revoked', 'API key revoked', {
      'api_key.id': id,
      'tenant.id': tenantId,
      'user.id': actorId,
    });
    return toView(key);
  }

  async find(keyId: string): Promise<ApiKeyRecord | null> {
    const key = await this.repo.findAnyTenant(keyId);
    if (!key) return null;
    return {
      id: key._id,
      tenantId: toTenantId(key.tenantId),
      scopes: key.scopes,
      sealedSecret: key.sealedSecret,
      requestsPerMinute: key.requestsPerMinute,
      expiresAt: key.expiresAt,
      revokedAt: key.revokedAt,
      lastUsedAt: key.lastUsedAt,
    };
  }

  async recordUse(key: ApiKeyRecord): Promise<void> {
    const now = new Date();
    const last = key.lastUsedAt?.getTime() ?? 0;
    if (now.getTime() - last < API_KEY_USE_RESOLUTION_MS) return;
    try {
      await this.repo.setLastUsed(key.tenantId, key.id, now);
    } catch (err) {
      // Only tells an admin whether a key is still in use; the request it
      // came with is genuine and goes on.
      this.logger.warn(
        'last-use-not-recorded',
        'API key last use not recorded',
        { 'api_key.id': key.id, 'tenant.id': key.tenantId },
        err,
      );
    }
  }

  private async newKey(
    tenantId: TenantId,
    createdBy: string,
    createdAt: Date,
    rest: Pick<ApiKey, 'name' | 'scopes' | 'requestsPerMinute' | 'expiresAt'>,
  ): Promise<{ doc: Omit<ApiKey, 'tenantId'>; secret: string }> {
    const _id = `ak_${randomBytes(12).toString('hex')}`;
    const issued = await this.signatures.issueSecret(tenantId, _id);
    return {
      doc: {
        _id,
        ...rest,
        sealedSecret: issued.sealedSecret,
        createdBy,
        createdAt,
      },
      secret: issued.secret,
    };
  }
}
