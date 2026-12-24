import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import type { TenantId } from '../../../kernel/keyspace';
import { UserLookupKey } from '../schemas/user-lookup-key.schema';

/** The one key per tenant that emails are looked up by, wrapped. */
@Injectable()
export class UserLookupKeysRepository extends TenantScopedRepository<UserLookupKey> {
  constructor(@InjectModel(UserLookupKey.name) model: Model<UserLookupKey>) {
    super(model);
  }

  async wrappedKey(tenantId: TenantId): Promise<string | null> {
    const row = await this.findOne(tenantId, { _id: tenantId })
      .lean<UserLookupKey>()
      .exec();
    return row?.wrapped ?? null;
  }

  /** Keeps `wrapped` unless there is a key already; the one that is kept. */
  async keep(tenantId: TenantId, wrapped: string): Promise<string> {
    try {
      await this.insert(tenantId, { _id: tenantId, wrapped });
    } catch (err) {
      // Two first sign-ups at once: both use the key that was kept.
      if ((err as { code?: number }).code !== 11000) throw err;
    }
    return (await this.wrappedKey(tenantId))!;
  }

  /** Only in place of the wrapping it was made from. */
  async rewrap(tenantId: TenantId, from: string, to: string): Promise<void> {
    await this.updateOne(
      tenantId,
      { _id: tenantId, wrapped: from },
      { $set: { wrapped: to } },
    ).exec();
  }
}
