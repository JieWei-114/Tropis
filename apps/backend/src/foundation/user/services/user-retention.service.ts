import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createLogger } from '../../../kernel/observability/logger';
import { runInTenant } from '../../../kernel/tenant/tenant.context';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../../../kernel/tenant/tenant-directory.port';
import { ANONYMIZE_BATCH } from '../constants/user-retention.constants';
import { UserRepository } from '../repositories/user.repository';
import { UserErasureService } from './user-erasure.service';

const DAY_MS = 86_400_000;

/**
 * Erases the accounts deleted more than DELETED_USER_RETENTION_DAYS ago
 * (UserErasureService), tenant by tenant. Does nothing while
 * the period is unset. Each tenant runs in its own tenant scope: a global
 * scope cannot read users, by design.
 */
@Injectable()
export class UserRetentionService {
  private readonly logger = createLogger('user');

  constructor(
    private readonly users: UserRepository,
    private readonly erasure: UserErasureService,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
    private readonly config: ConfigService,
  ) {}

  /**
   * Returns how many accounts it anonymized (0 when the period is unset).
   * Stops between two accounts once `signal` aborts; the next run takes up
   * the rest.
   */
  async anonymizeExpired({
    now = new Date(),
    signal,
  }: { now?: Date; signal?: AbortSignal } = {}): Promise<number> {
    const days = this.config.get<number>('DELETED_USER_RETENTION_DAYS');
    if (!days) {
      this.logger.info(
        'retention-off',
        'DELETED_USER_RETENTION_DAYS is not set; deleted accounts are kept',
      );
      return 0;
    }
    const before = new Date(now.getTime() - days * DAY_MS);
    let total = 0;
    for (const tenantId of await this.tenants.listIds()) {
      let count = 0;
      for (;;) {
        const found = await runInTenant(tenantId, async () => {
          const ids = await this.users.idsToErase(
            tenantId,
            before,
            ANONYMIZE_BATCH,
          );
          for (const id of ids) {
            signal?.throwIfAborted();
            await this.erasure.erase(tenantId, id);
          }
          return ids.length;
        });
        count += found;
        if (found < ANONYMIZE_BATCH) break;
      }
      if (count > 0) {
        this.logger.info(
          'deleted-users-anonymized',
          'Personal data of deleted accounts removed',
          {
            tenantId,
            'user.anonymized_count': count,
            'retention.days': days,
            'retention.cutoff': before.toISOString(),
          },
        );
      }
      total += count;
    }
    this.logger.info(
      'retention-run-done',
      'Deleted-account retention run done',
      { 'user.anonymized_count': total, 'retention.days': days },
    );
    return total;
  }
}
