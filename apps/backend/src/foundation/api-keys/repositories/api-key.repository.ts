import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { TenantId } from '../../../kernel/keyspace';
import { runGlobal } from '../../../kernel/tenant/tenant.context';
import type { DocumentsTransaction } from '../../../infrastructure/documents/documents.port';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import { sessionOf } from '../../../infrastructure/documents/transaction';
import { API_KEY_TENANT_INDEX } from '../constants/api-key.indexes';
import { ApiKey } from '../schemas/api-key.schema';

/** Neither revoked nor expired, as apiKeyStatus() reads one key. */
const live = (now: Date) => ({
  revokedAt: null,
  $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
});

@Injectable()
export class ApiKeyRepository
  extends TenantScopedRepository<ApiKey>
  implements OnModuleInit
{
  constructor(@InjectModel(ApiKey.name) model: Model<ApiKey>) {
    super(model);
  }

  onModuleInit(): Promise<void> {
    return assertIndexes(this.model, [API_KEY_TENANT_INDEX]);
  }

  /**
   * The key with this id, of whichever tenant: a signed request names only
   * its key, and the key names the tenant. The one read here across tenants.
   */
  findAnyTenant(id: string): Promise<ApiKey | null> {
    return runGlobal(() => this.model.findById(id).lean<ApiKey>().exec());
  }

  listLive(tenantId: TenantId, now: Date): Promise<ApiKey[]> {
    return this.find(tenantId, live(now)).lean<ApiKey[]>().exec();
  }

  /** The latest keys that were revoked or have expired. */
  listEnded(tenantId: TenantId, now: Date, limit: number): Promise<ApiKey[]> {
    return this.find(tenantId, { $nor: [live(now)] })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean<ApiKey[]>()
      .exec();
  }

  countLive(tenantId: TenantId, now: Date): Promise<number> {
    return this.countDocuments(tenantId, live(now)).exec();
  }

  findOwn(tenantId: TenantId, id: string): Promise<ApiKey | null> {
    return this.findOne(tenantId, { _id: id }).lean<ApiKey>().exec();
  }

  async create(
    tenantId: TenantId,
    key: Omit<ApiKey, 'tenantId'>,
    tx?: DocumentsTransaction,
  ): Promise<ApiKey> {
    return (await this.insert(tenantId, key, tx)).toObject();
  }

  /**
   * Ends a key at `expiresAt` in favour of its successor. False when it was
   * revoked, had expired or was replaced meanwhile, so of two concurrent
   * rotations one wins.
   */
  async replace(
    tenantId: TenantId,
    id: string,
    replacedBy: string,
    expiresAt: Date,
    now: Date,
    tx: DocumentsTransaction,
  ): Promise<boolean> {
    const { matchedCount } = await this.updateOne(
      tenantId,
      {
        _id: id,
        replacedBy: null,
        ...live(now),
      },
      { $set: { replacedBy, expiresAt } },
      { session: sessionOf(tx) },
    ).exec();
    return matchedCount === 1;
  }

  /** The revoked key; one revoked before keeps its first time. Null: no such key. */
  async revoke(
    tenantId: TenantId,
    id: string,
    now: Date,
  ): Promise<ApiKey | null> {
    await this.updateOne(
      tenantId,
      { _id: id, revokedAt: null },
      { $set: { revokedAt: now } },
    ).exec();
    return this.findOwn(tenantId, id);
  }

  async setLastUsed(tenantId: TenantId, id: string, at: Date): Promise<void> {
    await this.updateOne(
      tenantId,
      { _id: id },
      { $max: { lastUsedAt: at } },
    ).exec();
  }
}
