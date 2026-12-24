import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { TenantId } from '../../../kernel/keyspace';
import type { DocumentsTransaction } from '../../../infrastructure/documents/documents.port';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import { sessionOf } from '../../../infrastructure/documents/transaction';
import { CREDENTIALS_PROVIDER_INDEX } from '../constants/credentials.indexes';
import type { NewCredentials } from '../interfaces/credentials.interface';
import { Credentials } from '../schemas/credentials.schema';

const LIVE = { deletedAt: null } as const;

@Injectable()
export class CredentialsRepository
  extends TenantScopedRepository<Credentials>
  implements OnModuleInit
{
  constructor(@InjectModel(Credentials.name) model: Model<Credentials>) {
    super(model);
  }

  /** Refuses to boot without the index that keeps a provider identity unique. */
  onModuleInit(): Promise<void> {
    return assertIndexes(this.model, [CREDENTIALS_PROVIDER_INDEX]);
  }

  async create(
    tenantId: TenantId,
    userId: string,
    credentials: NewCredentials,
    tx?: DocumentsTransaction,
  ): Promise<void> {
    const doc = { _id: userId, ...credentials };
    await this.insert(tenantId, doc as Partial<Credentials>, tx);
  }

  async findPasswordHash(
    tenantId: TenantId,
    userId: string,
  ): Promise<string | null> {
    const found = await this.findOne(tenantId, { _id: userId, ...LIVE })
      .select({ passwordHash: 1 })
      .lean<Pick<Credentials, 'passwordHash'>>()
      .exec();
    return found?.passwordHash || null;
  }

  /** The account a provider identity signs in to. */
  async findUserIdByProvider(
    tenantId: TenantId,
    provider: string,
    providerId: string,
  ): Promise<string | null> {
    const found = await this.findOne(tenantId, {
      provider,
      providerId,
      ...LIVE,
    })
      .select({ _id: 1 })
      .lean<{ _id: unknown }>()
      .exec();
    return found ? String(found._id) : null;
  }

  /** Sets the password, also on an account that had none. */
  async setPasswordHash(
    tenantId: TenantId,
    userId: string,
    passwordHash: string,
    tx?: DocumentsTransaction,
  ): Promise<void> {
    await this.updateOne(
      tenantId,
      { _id: userId, ...LIVE },
      { $set: { passwordHash } },
      { upsert: true, session: sessionOf(tx) },
    ).exec();
  }

  /** Swaps one hash of the same password for another, only while `from` is still stored. */
  async replacePasswordHash(
    tenantId: TenantId,
    userId: string,
    from: string,
    to: string,
  ): Promise<void> {
    await this.updateOne(
      tenantId,
      { _id: userId, passwordHash: from, ...LIVE },
      { $set: { passwordHash: to } },
    ).exec();
  }

  async markDeleted(
    tenantId: TenantId,
    userId: string,
    tx?: DocumentsTransaction,
  ): Promise<void> {
    await this.updateOne(
      tenantId,
      { _id: userId },
      { $set: { deletedAt: new Date() } },
      { session: sessionOf(tx) },
    ).exec();
  }

  async purge(
    tenantId: TenantId,
    userId: string,
    tx: DocumentsTransaction,
  ): Promise<void> {
    await this.findOneAndDelete(
      tenantId,
      { _id: userId },
      { session: sessionOf(tx) },
    ).exec();
  }
}
