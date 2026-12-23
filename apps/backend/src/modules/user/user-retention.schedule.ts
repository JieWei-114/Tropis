import { Inject, Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { createLogger } from '../../common/observability/logger';
import { runGlobal } from '../../common/tenant/tenant.context';
import { JOBS, type JobsPort } from '../../infrastructure/jobs/jobs.port';
import {
  ANONYMIZE_DELETED_USERS_JOB,
  QUEUE_USER_MAINTENANCE,
} from './constants/user-retention.constants';

/**
 * Scheduler role: once a day, enqueue the deleted-account anonymization for a
 * worker (UserRetentionJob). The job id is the date, so extra scheduler
 * replicas enqueue it once. The worker decides whether to act (the
 * retention period lives in its config).
 */
@Injectable()
export class UserRetentionSchedule {
  private readonly logger = createLogger('user');

  constructor(@Inject(JOBS) private readonly jobs: JobsPort) {}

  @Cron('0 4 * * *', { timeZone: 'Etc/UTC' })
  async enqueue(): Promise<void> {
    const day = new Date().toISOString().slice(0, 10);
    try {
      await runGlobal(() =>
        this.jobs.enqueue(
          QUEUE_USER_MAINTENANCE,
          ANONYMIZE_DELETED_USERS_JOB,
          {},
          { jobId: `${ANONYMIZE_DELETED_USERS_JOB}-${day}` },
        ),
      );
    } catch (err) {
      this.logger.warn(
        'retention-enqueue-failed',
        "Deleted-account retention run not enqueued; tomorrow's run covers it",
        {},
        err,
      );
    }
  }
}
