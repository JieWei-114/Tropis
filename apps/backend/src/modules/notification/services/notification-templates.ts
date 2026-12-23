import { Injectable } from '@nestjs/common';
import type { TenantId } from '../../../common/keyspace';
import type { EmailPayload } from './notification.service';

/**
 * Renders one email for one user at send time: looks up the recipient and
 * builds the message, or returns null when there is no one to send to any
 * more (the account is gone or not active).
 */
export type EmailTemplate = (
  tenantId: TenantId,
  userId: string,
) => Promise<EmailPayload | null>;

/**
 * The email templates the notification worker can render, registered by the
 * modules that own them (the user module registers `welcome`), so a job
 * names a template and a user and carries no address or message: the queue,
 * and the dead-letter queue that keeps failed jobs, hold no personal data,
 * and a send reaches the address the user has when it runs.
 */
@Injectable()
export class NotificationTemplates {
  private readonly emails = new Map<string, EmailTemplate>();

  registerEmail(name: string, render: EmailTemplate): void {
    if (this.emails.has(name)) {
      throw new Error(
        `Email template ${JSON.stringify(name)} registered twice`,
      );
    }
    this.emails.set(name, render);
  }

  email(name: string): EmailTemplate | undefined {
    return this.emails.get(name);
  }
}
