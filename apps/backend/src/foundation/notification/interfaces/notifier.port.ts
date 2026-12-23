import type { TenantId } from '../../../kernel/keyspace';
import type { EmailTemplateName } from '../constants/notification.constants';

/**
 * What other modules ask of notification: an email from one of its
 * templates, to one user. The template and the recipient lookup are
 * notification's, so a caller passes no address or HTML and a copy change
 * is one module's review.
 */
export const NOTIFIER = Symbol('NOTIFIER');

export interface NotifierPort {
  /**
   * Queues the email for the notification worker, which renders it when it
   * runs (no address in the queue) and retries a failed send. `jobId` makes
   * it idempotent: one send per id, however often it is queued. BullMQ
   * rejects ':' in it.
   */
  queueEmail(
    tenantId: TenantId,
    userId: string,
    template: EmailTemplateName,
    jobId: string,
  ): Promise<void>;

  /**
   * Renders and sends the email now. 'skipped' when the user is gone or has
   * no address; rejects when the send fails, so the caller's retry engages
   * (a workflow activity).
   */
  sendEmailNow(
    tenantId: TenantId,
    userId: string,
    template: EmailTemplateName,
  ): Promise<'sent' | 'skipped'>;
}
