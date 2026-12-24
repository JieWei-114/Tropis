import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  DOCUMENTS,
  type DocumentsPort,
} from '../../../infrastructure/documents/documents.port';
import { OutboxService } from '../../../infrastructure/outbox/outbox.service';
import { CredentialsService } from '../../identity/services/credentials.service';
import {
  USER_ERROR_CODES,
  USER_EVENTS,
  USER_TOPIC,
} from '../constants/user.constants';
import { UserRepository } from '../repositories/user.repository';

/**
 * Removes a deleted user's personal data for good. What MongoDB holds goes in
 * one transaction with the identity.user.erased event, so the event exists
 * exactly when the account is anonymized; every other store is emptied by a
 * consumer of that event (docs/deployment.md, Personal data), which the
 * broker redelivers until it succeeds. The search index, vectors and cache
 * were already emptied when the user was deleted.
 */
@Injectable()
export class UserErasureService {
  private readonly logger = createLogger('user');

  constructor(
    private readonly users: UserRepository,
    private readonly credentials: CredentialsService,
    private readonly outbox: OutboxService,
    @Inject(DOCUMENTS) private readonly documents: DocumentsPort,
  ) {}

  /**
   * Safe to repeat: a user already erased only has the event published again,
   * which asks every store once more (after restoring one from a backup).
   */
  async erase(tenantId: TenantId, userId: string): Promise<void> {
    await this.documents.withTransaction(async (tx) => {
      const state = await this.users.lifecycle(tenantId, userId, tx);
      if (!state) throw new AppError(USER_ERROR_CODES.NOT_FOUND);
      if (state === 'live') {
        throw new AppError('FAILED_PRECONDITION', {
          detail: 'Delete the user before erasing their personal data',
        });
      }
      await this.credentials.purge(tenantId, userId, tx);
      await this.users.anonymize(tenantId, userId, tx);
      await this.outbox.write(
        {
          topic: USER_TOPIC,
          aggregateId: userId,
          type: USER_EVENTS.ERASED,
          tenantId,
          data: { userId, tenantId },
        },
        tx,
      );
    });
    this.logger.info('user-erased', 'Personal data of a deleted user removed', {
      tenantId,
      'user.id': userId,
    });
  }
}
