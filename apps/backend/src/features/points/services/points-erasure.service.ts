import { Injectable } from '@nestjs/common';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import { PointsKeysRepository } from '../repositories/points-keys.repository';

/**
 * Forgets an erased person by destroying the key of their notes. The entries
 * stay: they carry amounts and an id that names nobody any more, and without
 * them the tenant's totals would no longer add up.
 */
@Injectable()
export class PointsErasureService {
  private readonly logger = createLogger('points');

  constructor(private readonly keys: PointsKeysRepository) {}

  async forget(tenantId: TenantId, userId: string): Promise<void> {
    if (!(await this.keys.destroy(tenantId, userId))) return;
    this.logger.info('notes-shredded', 'Key of an erased person destroyed', {
      'tenant.id': tenantId,
      'user.id': userId,
    });
  }
}
