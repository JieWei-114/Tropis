import { Inject, Injectable } from '@nestjs/common';
import { EVENT_TYPES } from '@tropis/contracts-events';
import { AppError } from '../../../kernel/errors';
import { toTenantId, type TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import { parseTenantId } from '../../../kernel/tenant/tenant.context';
import type {
  RegisterTenantInput,
  TenantDirectory,
  TenantRecord,
} from '../../../kernel/tenant/tenant-directory.port';
import {
  CACHE,
  type CachePort,
} from '../../../infrastructure/cache/cache.port';
import {
  DOCUMENTS,
  type DocumentsPort,
} from '../../../infrastructure/documents/documents.port';
import { OutboxService } from '../../../infrastructure/outbox/outbox.service';
import { TenantRepository } from '../repositories/tenant.repository';
import type { TenantDocument } from '../schemas/tenant.schema';
import {
  TENANT_RECORD_CACHE,
  TENANT_RECORD_CACHE_TTL_SECONDS,
  TENANT_TOPIC,
} from '../constants/tenant.constants';

function toRecord(doc: TenantDocument): TenantRecord {
  return {
    id: toTenantId(doc._id),
    name: doc.name,
    status: doc.status,
    selfSignup: doc.selfSignup === true,
    region: doc.region ?? '',
  };
}

/**
 * TenantDirectory over the `tenants` documents collection. Lookups are
 * cached in the shared cache and a change removes the entry, so suspending a
 * tenant applies to the next request on every process; only if that removal
 * fails does the old record live on, for a minute at most.
 */
@Injectable()
export class TenantDirectoryService implements TenantDirectory {
  private readonly logger = createLogger('tenant');

  constructor(
    private readonly repo: TenantRepository,
    @Inject(CACHE) private readonly cache: CachePort,
    @Inject(DOCUMENTS) private readonly documents: DocumentsPort,
    private readonly outbox: OutboxService,
  ) {}

  find(id: TenantId): Promise<TenantRecord | null> {
    const tenantId = parseTenantId(id);
    return this.cache.getOrLoad(
      TENANT_RECORD_CACHE.forTenant(tenantId),
      TENANT_RECORD_CACHE_TTL_SECONDS,
      async () => {
        const doc = await this.repo.findById(tenantId);
        return doc ? toRecord(doc) : null;
      },
    );
  }

  /** Every registered tenant, uncached: jobs that run once per tenant. */
  async listIds(): Promise<TenantId[]> {
    return (await this.repo.listIds()).map(parseTenantId);
  }

  async list(offset: number, limit: number): Promise<TenantRecord[]> {
    return (await this.repo.page(offset, limit)).map(toRecord);
  }

  async create(input: RegisterTenantInput): Promise<TenantRecord> {
    const id = parseTenantId(input.id);
    const doc = await this.repo.insert({
      _id: id,
      name: input.name,
      status: input.status ?? 'active',
      selfSignup: input.selfSignup ?? false,
      region: input.region ?? '',
    });
    if (!doc) throw new AppError('TENANT_ALREADY_EXISTS');
    // It may be cached as not registered.
    await this.forget(id);
    return toRecord(doc);
  }

  async update(
    tenantId: TenantId,
    patch: Partial<Omit<TenantRecord, 'id'>>,
  ): Promise<TenantRecord> {
    const id = parseTenantId(tenantId);
    const doc = await this.documents.withTransaction(async (tx) => {
      const before = await this.repo.findById(id, tx);
      const after = before && (await this.repo.update(id, patch, tx));
      if (!after) throw new AppError('TENANT_NOT_FOUND');
      if (before.status !== 'suspended' && after.status === 'suspended') {
        await this.outbox.write(
          {
            topic: TENANT_TOPIC,
            aggregateId: `tenant-${id}`,
            subject: id,
            type: EVENT_TYPES.TENANT_SUSPENDED,
            tenantId: id,
            data: { tenantId: id },
          },
          tx,
        );
      }
      return after;
    });
    await this.forget(id);
    return toRecord(doc);
  }

  /** The record as stored now; throws when the cached one cannot be removed. */
  async refresh(id: TenantId): Promise<TenantRecord | null> {
    await this.cache.del(TENANT_RECORD_CACHE.forTenant(id));
    return this.find(id);
  }

  /** Best effort: a cache that cannot be reached expires the entry itself. */
  private async forget(id: TenantId): Promise<void> {
    await this.cache
      .del(TENANT_RECORD_CACHE.forTenant(id))
      .catch((err: unknown) =>
        this.logger.warn(
          'tenant-cache-stale',
          'The tenant changed, but its cached record could not be removed; it applies once that expires',
          { 'tenant.id': id, 'cache.ttl_s': TENANT_RECORD_CACHE_TTL_SECONDS },
          err,
        ),
      );
  }
}
