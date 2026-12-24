import { Injectable } from '@nestjs/common';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import { assertSingleRecipient } from '../../../infrastructure/mail/mail-recipient';
import type { EmailTemplateName } from '../constants/notification.constants';
import type { NotifierPort } from '../interfaces/notifier.port';
import { NotificationTemplates } from './notification-templates';
import { NotificationService } from './notification.service';

/** NotifierPort (NOTIFIER), what other modules use of notification. */
@Injectable()
export class NotifierService implements NotifierPort {
  private readonly logger = createLogger('notification');

  constructor(
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplates,
  ) {}

  async queueEmail(
    tenantId: TenantId,
    userId: string,
    template: EmailTemplateName,
    jobId: string,
  ): Promise<void> {
    await this.notifications.enqueue(
      tenantId,
      { userId, channel: 'email', template },
      jobId,
    );
  }

  async sendEmailNow(
    tenantId: TenantId,
    userId: string,
    template: EmailTemplateName,
  ): Promise<'sent' | 'skipped'> {
    const email = await this.templates.email(template, tenantId, userId);
    if (!email) {
      this.logger.info(
        'email-skipped',
        'Email not sent: the user is gone or has no address',
        { tenantId, 'user.id': userId, 'notification.template': template },
      );
      return 'skipped';
    }
    assertSingleRecipient(email.to);
    await this.notifications.sendEmail(email);
    return 'sent';
  }
}
