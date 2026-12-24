import type { JobsPort } from '../../../infrastructure/jobs/jobs.port';
import {
  ANONYMIZE_DELETED_USERS_JOB,
  QUEUE_USER_MAINTENANCE,
} from '../constants/user-retention.constants';
import { UserRetentionJob } from '../processors/user-retention.job';
import type { UserRetentionService } from '../services/user-retention.service';
import { UserRetentionSchedule } from '../user-retention.schedule';

describe('UserRetentionSchedule', () => {
  const jobs = { enqueue: jest.fn() };
  const schedule = new UserRetentionSchedule(jobs as unknown as JobsPort);

  beforeEach(() => jest.resetAllMocks());

  // One run a day whatever the number of scheduler replicas: the job id is
  // the date, so a second enqueue of the same day is dropped by the queue.
  it('enqueues one run per day, keyed by the date', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-22T04:00:00Z'));
    try {
      await schedule.enqueue();
    } finally {
      jest.useRealTimers();
    }
    expect(jobs.enqueue).toHaveBeenCalledWith(
      null,
      QUEUE_USER_MAINTENANCE,
      ANONYMIZE_DELETED_USERS_JOB,
      {},
      { jobId: 'anonymize-deleted-users-2026-12-22' },
    );
  });

  it('survives an unavailable queue: tomorrow runs again', async () => {
    jobs.enqueue.mockRejectedValue(new Error('redis down'));
    await expect(schedule.enqueue()).resolves.toBeUndefined();
  });
});

describe('UserRetentionJob', () => {
  const retention = { anonymizeExpired: jest.fn() };
  const job = new UserRetentionJob(
    retention as unknown as UserRetentionService,
  );

  beforeEach(() => jest.resetAllMocks());

  it('runs the anonymization for its job, and nothing for another name', async () => {
    await job.process({ name: 'other' } as never);
    expect(retention.anonymizeExpired).not.toHaveBeenCalled();

    await job.process({ name: ANONYMIZE_DELETED_USERS_JOB } as never);
    expect(retention.anonymizeExpired).toHaveBeenCalledTimes(1);
  });
});
