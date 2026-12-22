import { parseTenantId } from '../../../common/tenant/tenant.context';
import { createLogger } from '../../../common/observability/logger';
import { JobHandler } from '../../../infrastructure/jobs/job-handler.decorator';
import { assertSingleRecipient } from '../../../infrastructure/mail/mail-recipient';
import type {
  JobContext,
  JobProcessor,
} from '../../../infrastructure/jobs/jobs.port';
import {
  JOB_SEND_NOTIFICATION,
  QUEUE_NOTIFICATION,
  type NotificationJobData,
} from '../constants/notification.constants';
import { NotificationService } from '../services/notification.service';

/**
 * Consumer of the notification queue. A thrown error fails the attempt; the
 * jobs capability retries it and, once retries are exhausted, moves it to the
 * dead-letter queue. An email job whose recipient is not one address fails
 * permanently (VALIDATION_FAILED), without retries. A job with a dedup key
 * is sent at most once per key, as the notification ledger records it.
 */
@JobHandler(QUEUE_NOTIFICATION)
export class NotificationProcessor implements JobProcessor<NotificationJobData> {
  private readonly logger = createLogger('notification');

  constructor(private readonly notifications: NotificationService) {}

  async process(job: JobContext<NotificationJobData>): Promise<void> {
    const fields = {
      'job.name': job.name,
      'messaging.message.id': job.id,
      'user.id': job.data.userId,
      tenantId: job.data.tenantId,
      'notification.channel': job.data.channel,
      'notification.template': job.data.template,
    };
    this.logger.info('job-processing', 'Processing notification job', fields);

    if (job.name !== JOB_SEND_NOTIFICATION) {
      this.logger.warn(
        'job-unknown',
        'Notification job of an unknown name; completed without effect',
        fields,
      );
      return;
    }
    const { tenantId, dedupKey } = job.data;
    const send = this.sender(job.data);
    if (!send) {
      this.logger.warn(
        'job-without-recipient',
        'Notification job names no recipient for its channel; completed without effect',
        fields,
      );
      return;
    }
    if (dedupKey) {
      await this.notifications.sendOnce(
        parseTenantId(tenantId),
        dedupKey,
        send,
      );
      return;
    }
    await send();
  }

  /** The send this job asks for, or undefined when it names no recipient. */
  private sender(data: NotificationJobData): (() => Promise<void>) | undefined {
    const { tenantId, userId, channel, template, payload } = data;
    if (channel === 'email' && payload['to']) {
      const to = payload['to'];
      assertSingleRecipient(to);
      return () =>
        this.notifications.sendEmail({
          to,
          subject: (payload['subject'] as string) ?? template,
          html: (payload['html'] as string) ?? `<p>${template}</p>`,
          text: payload['text'] as string,
        });
    }
    if (channel === 'sms' && payload['to']) {
      return () =>
        this.notifications.sendSms({
          to: payload['to'] as string,
          body: (payload['body'] as string) ?? template,
        });
    }
    if (channel === 'in-app') {
      return () =>
        this.notifications.sendPush({
          tenantId: parseTenantId(tenantId),
          userId,
          message:
            typeof payload['message'] === 'string'
              ? payload['message']
              : template,
        });
    }
    return undefined;
  }
}
