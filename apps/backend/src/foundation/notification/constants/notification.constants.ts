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

/**
 * The emails notification renders (services/notification-templates.ts).
 * A name is stored in queued jobs: rename one only after the queue holds no
 * job naming it.
 */
export const EMAIL_TEMPLATE = {
  WELCOME: 'welcome',
  ONBOARDING_FOLLOW_UP: 'onboarding-follow-up',
} as const;

export type EmailTemplateName =
  (typeof EMAIL_TEMPLATE)[keyof typeof EMAIL_TEMPLATE];

export interface NotificationJobData {
  /** Owning tenant; an in-app push reaches only this tenant's user room. */
  tenantId: string;
  userId: string;
  channel: 'email' | 'sms' | 'in-app';
  /**
   * For email, a template the worker renders at send time
   * (EMAIL_TEMPLATE, NotificationTemplates), looking the recipient up by
   * tenantId + userId: no address or message travels in the job.
   */
  template: string;
  /**
   * Channel data that is not personal (an in-app message). An email job
   * with `payload.to` is the pre-template shape, still sent so jobs queued
   * by the previous release drain; nothing enqueues it any more, and the
   * branch goes once those are gone.
   */
  payload?: Record<string, unknown>;
  /**
   * Set from the enqueue's job id: the key under which the notification
   * ledger records the send, so it is sent once (NotificationService.sendOnce).
   */
  dedupKey?: string;
}
