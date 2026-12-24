import { Injectable } from '@nestjs/common';
import { JobHandler } from '../../../infrastructure/jobs/job-handler.decorator';
import type {
  JobContext,
  JobProcessor,
} from '../../../infrastructure/jobs/jobs.port';
import {
  ANONYMIZE_DELETED_USERS_JOB,
  QUEUE_USER_MAINTENANCE,
} from '../constants/user-retention.constants';
import { UserRetentionService } from '../services/user-retention.service';

/** Runs the daily anonymization the scheduler enqueues (user-retention.schedule.ts). */
@Injectable()
@JobHandler(QUEUE_USER_MAINTENANCE)
export class UserRetentionJob implements JobProcessor {
  constructor(private readonly retention: UserRetentionService) {}

  async process(job: JobContext<unknown>): Promise<void> {
    if (job.name !== ANONYMIZE_DELETED_USERS_JOB) return;
    await this.retention.anonymizeExpired({ signal: job.signal });
  }
}
