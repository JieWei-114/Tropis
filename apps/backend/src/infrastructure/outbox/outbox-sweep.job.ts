import { Injectable } from '@nestjs/common';
import { createLogger } from '../../kernel/observability/logger';
import { JobHandler } from '../jobs/job-handler.decorator';
import type { JobProcessor } from '../jobs/jobs.port';
import { MAX_ATTEMPTS, QUEUE_OUTBOX_MAINTENANCE } from './outbox.constants';
import { OutboxService } from './outbox.service';

/**
 * Runs the outbox sweep the scheduler enqueues (outbox-sweep.schedule.ts):
 * dead-letters what has no attempt left, repairs heads and reports DEAD rows.
 * Next to the job workers, not the relay, which may be other pods. A sweep
 * that fails is not retried: the next minute has one of its own.
 */
@Injectable()
@JobHandler(QUEUE_OUTBOX_MAINTENANCE)
export class OutboxSweepJob implements JobProcessor {
  private readonly logger = createLogger('outbox');

  constructor(private readonly outbox: OutboxService) {}

  async process(): Promise<void> {
    try {
      const dead = await this.outbox.deadLetterExhausted(MAX_ATTEMPTS);
      const backlog = await this.outbox.countDead();
      const repaired = await this.outbox.repairHeads();
      if (repaired > 0) {
        this.logger.info('heads-repaired', 'Outbox heads repaired', {
          'outbox.heads_repaired': repaired,
        });
      }
      if (dead > 0 || backlog > 0) {
        this.logger.error(
          'dead-backlog',
          'Outbox has DEAD rows blocking their aggregates',
          undefined,
          {
            'outbox.dead_lettered': dead,
            'outbox.dead_backlog': backlog,
          },
        );
      }
    } catch (err) {
      this.logger.warn('sweep-failed', 'Outbox sweep failed', {}, err);
    }
  }
}
