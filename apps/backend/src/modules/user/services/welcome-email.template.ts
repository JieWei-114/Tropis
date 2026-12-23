import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantId } from '../../../common/keyspace';
import { escapeHtml } from '../../../common/utils/escape-html';
import type { EmailPayload } from '../../notification/services/notification.service';
import { NotificationTemplates } from '../../notification/services/notification-templates';
import { UserRepository } from '../repositories/user.repository';

export const WELCOME_TEMPLATE = 'welcome';

/**
 * The welcome email, rendered when the notification worker sends it: the
 * job carries only the tenant and user id, and the address and name are
 * read here, so they never sit in the queue or its dead-letter queue.
 */
@Injectable()
export class WelcomeEmailTemplate implements OnModuleInit {
  constructor(
    private readonly templates: NotificationTemplates,
    private readonly users: UserRepository,
  ) {}

  onModuleInit(): void {
    this.templates.registerEmail(WELCOME_TEMPLATE, (tenantId, userId) =>
      this.render(tenantId, userId),
    );
  }

  /**
   * The email, or null when the account was deleted before the send (or has
   * no address). Any status is welcomed, as when the address travelled in
   * the job.
   */
  async render(
    tenantId: TenantId,
    userId: string,
  ): Promise<EmailPayload | null> {
    const user = await this.users.findById(tenantId, userId);
    if (!user?.email) return null;
    return {
      to: user.email,
      subject: 'Welcome!',
      html: `<p>Hi ${escapeHtml(user.name || 'there')}, welcome to the platform.</p>`,
    };
  }
}
