import { Inject, Injectable } from '@nestjs/common';
import type { TenantId } from '../../../kernel/keyspace';
import { NotificationLedgerRepository } from '../repositories/notification-ledger.repository';
import { createLogger } from '../../../kernel/observability/logger';
import {
  JOBS,
  type EnqueuedJob,
  type JobsPort,
} from '../../../infrastructure/jobs/jobs.port';
import { MAIL, type MailPort } from '../../../infrastructure/mail/mail.port';
import {
  REALTIME,
  type RealtimePort,
} from '../../../infrastructure/realtime/realtime.port';
import {
  JOB_SEND_NOTIFICATION,
  QUEUE_NOTIFICATION,
  type NotificationJobData,
} from '../constants/notification.constants';

export interface EmailPayload {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface SmsPayload {
  to: string; // E.164 format e.g. "+60123456789"
  body: string;
}

/**
 * An in-app message: always the realtime `notification` push, so the client
 * knows its shape (REALTIME_EVENTS in @tropis/shared).
 */
export interface PushPayload {
  tenantId: TenantId;
  userId: string;
  message: string;
}

@Injectable()
export class NotificationService {
  private readonly logger = createLogger('notification');

  constructor(
    @Inject(REALTIME) private readonly realtime: RealtimePort,
    @Inject(MAIL) private readonly mail: MailPort,
    @Inject(JOBS) private readonly jobs: JobsPort,
    private readonly ledger: NotificationLedgerRepository,
  ) {}

  /**
   * Queues a notification for the notification worker, which retries it and
   * dead-letters it once retries are exhausted. A `jobId` makes it
   * idempotent twice over: a second enqueue with the same id is dropped
   * while the queue still holds the job, and the id is the job's dedup key
   * in the notification ledger, so a replay after that does not send again
   * (sendOnce).
   */
  enqueue(
    tenantId: TenantId,
    job: Omit<NotificationJobData, 'tenantId'>,
    jobId?: string,
  ): Promise<EnqueuedJob> {
    return this.jobs.enqueue(
      tenantId,
      QUEUE_NOTIFICATION,
      JOB_SEND_NOTIFICATION,
      { ...job, tenantId, ...(jobId && { dedupKey: jobId }) },
      { jobId },
    );
  }

  /**
   * Runs `send` unless the ledger says the notification under `key` was
   * already sent, then records it. A crash between the send and the record
   * sends once more on the retry (at least once, never lost).
   */
  async sendOnce(
    tenantId: TenantId,
    key: string,
    send: () => Promise<void>,
  ): Promise<'sent' | 'already-sent'> {
    if (await this.ledger.wasSent(tenantId, key)) {
      this.logger.info(
        'notification-already-sent',
        'Notification already sent under this key; not sent again',
        { tenantId, 'notification.key': key },
      );
      return 'already-sent';
    }
    await send();
    await this.ledger.recordSent(tenantId, key);
    return 'sent';
  }

  /**
   * Rejects when the send fails, so the caller's retry engages: the job is
   * retried and then dead-lettered, the workflow activity retried by the
   * engine. The caller's failure handling logs it.
   */
  async sendEmail(payload: EmailPayload): Promise<void> {
    await this.mail.send(payload);
    this.logger.info('email-sent', 'Email sent', {
      'mail.subject': payload.subject,
    });
  }

  /** No SMS gateway is wired: the message is logged, not sent. */
  sendSms(payload: SmsPayload): Promise<void> {
    this.logger.info(
      'sms-stubbed',
      'SMS logged by the stub provider, not sent',
      {
        'sms.body_length': payload.body.length,
      },
    );
    return Promise.resolve();
  }

  async sendPush(payload: PushPayload): Promise<void> {
    await this.realtime.publishToUser(payload.tenantId, payload.userId, {
      case: 'notification',
      value: { message: payload.message },
    });
    this.logger.info('push-sent', 'In-app push sent', {
      'user.id': payload.userId,
    });
  }

  /** Best effort over every channel given: a failed one is logged, not thrown. */
  async sendAll(opts: {
    email?: EmailPayload;
    sms?: SmsPayload;
    push?: PushPayload;
  }): Promise<void> {
    const tasks: Array<{ channel: string; run: Promise<void> }> = [];
    if (opts.email) {
      tasks.push({ channel: 'email', run: this.sendEmail(opts.email) });
    }
    if (opts.sms) tasks.push({ channel: 'sms', run: this.sendSms(opts.sms) });
    if (opts.push) {
      tasks.push({ channel: 'in-app', run: this.sendPush(opts.push) });
    }
    const results = await Promise.allSettled(tasks.map((t) => t.run));
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        this.logger.warn(
          'notification-send-failed',
          'A notification channel failed; the others were sent',
          { 'notification.channel': tasks[i].channel },
          result.reason,
        );
      }
    });
  }
}
