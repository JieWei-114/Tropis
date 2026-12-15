import type { JobQueueDefinition } from '../../../infrastructure/jobs/jobs.registry';

export const QUEUE_NOTIFICATION = 'notification';

/**
 * Three attempts with backoff; exhausted jobs move to the dead-letter queue.
 * Five sends at once per process; an attempt that takes longer than 30 s
 * (an SMTP server that accepted the connection and stalled) fails and is
 * retried.
 */
export const NOTIFICATION_QUEUE: JobQueueDefinition = {
  name: QUEUE_NOTIFICATION,
  processing: { concurrency: 5, lockDurationMs: 60_000, timeoutMs: 30_000 },
  defaults: {
    attempts: 3,
    backoff: { type: 'exponential', delayMs: 2000 },
    removeOnComplete: 100,
    removeOnFail: 500,
  },
  deadLetter: true,
};

export const JOB_SEND_NOTIFICATION = 'send-notification';

export interface NotificationJobData {
  /** Owning tenant; an in-app push reaches only this tenant's user room. */
  tenantId: string;
  userId: string;
  channel: 'email' | 'sms' | 'in-app';
  template: string;
  payload: Record<string, unknown>;
  /**
   * Set from the enqueue's job id: the key under which the notification
   * ledger records the send, so it is sent once (NotificationService.sendOnce).
   */
  dedupKey?: string;
}
