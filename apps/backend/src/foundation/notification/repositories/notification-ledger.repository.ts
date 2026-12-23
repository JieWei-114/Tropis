import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { TenantId } from '../../../kernel/keyspace';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import {
  NOTIFICATION_LEDGER_INDEXES,
  NOTIFICATION_LEDGER_RETENTION_DAYS,
} from '../constants/notification.indexes';
import { NotificationLedger } from '../schemas/notification-ledger.schema';

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class NotificationLedgerRepository
  extends TenantScopedRepository<NotificationLedger>
  implements OnModuleInit
{
  constructor(
    @InjectModel(NotificationLedger.name) model: Model<NotificationLedger>,
  ) {
    super(model);
  }

  /** Refuses to boot without the unique key index the dedup relies on. */
  onModuleInit(): Promise<void> {
    return assertIndexes(this.model, NOTIFICATION_LEDGER_INDEXES);
  }

  async wasSent(tenantId: TenantId, key: string): Promise<boolean> {
    return (await this.findOne(tenantId, { key }).lean().exec()) !== null;
  }

  async recordSent(tenantId: TenantId, key: string): Promise<void> {
    const now = Date.now();
    await this.updateOne(
      tenantId,
      { key },
      {
        $setOnInsert: {
          sentAt: new Date(now),
          expireAt: new Date(now + NOTIFICATION_LEDGER_RETENTION_DAYS * DAY_MS),
        },
      },
      { upsert: true },
    ).exec();
  }
}
