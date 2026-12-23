import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { Tenant, TenantDocument } from '../schemas/tenant.schema';

@Injectable()
export class TenantRepository {
  constructor(
    @InjectModel(Tenant.name) private readonly model: Model<Tenant>,
  ) {}

  findById(id: string): Promise<TenantDocument | null> {
    return this.model.findById(id).exec();
  }

  /** Every registered tenant's id, for jobs that run once per tenant. */
  async listIds(): Promise<string[]> {
    const rows = await this.model.find({}, { _id: 1 }).lean().exec();
    return rows.map((r) => String(r._id));
  }

  /** Tenants by id, from `offset`: the registry is small and read by operators. */
  page(offset: number, limit: number): Promise<TenantDocument[]> {
    return this.model.find().sort({ _id: 1 }).skip(offset).limit(limit).exec();
  }

  /** Null when the id is taken (the _id index decides, so a race has one winner). */
  async insert(tenant: Tenant): Promise<TenantDocument | null> {
    try {
      return await this.model.create(tenant);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return null;
      throw err;
    }
  }

  update(
    id: string,
    fields: Partial<Omit<Tenant, '_id'>>,
  ): Promise<TenantDocument | null> {
    return this.model
      .findByIdAndUpdate(id, { $set: fields }, { returnDocument: 'after' })
      .exec();
  }

  upsert(tenant: Tenant): Promise<TenantDocument> {
    const { _id, ...fields } = tenant;
    return this.model
      .findOneAndUpdate(
        { _id },
        { $set: fields },
        { upsert: true, returnDocument: 'after', includeResultMetadata: false },
      )
      .orFail()
      .exec();
  }
}
