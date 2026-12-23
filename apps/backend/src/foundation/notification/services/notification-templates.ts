import { Injectable } from '@nestjs/common';
import type { TenantId } from '../../../kernel/keyspace';
import { escapeHtml } from '../../../kernel/utils/escape-html';
import {
  UserService,
  type UserRecipient,
} from '../../user/services/user.service';
import {
  EMAIL_TEMPLATE,
  type EmailTemplateName,
} from '../constants/notification.constants';
import type { EmailPayload } from './notification.service';

/** The message of one template for one recipient with an address. */
type Render = (
  to: Required<Pick<UserRecipient, 'email'>> & UserRecipient,
) => Omit<EmailPayload, 'to'>;

const EMAILS: Record<EmailTemplateName, Render> = {
  [EMAIL_TEMPLATE.WELCOME]: ({ name }) => ({
    subject: 'Welcome!',
    html: `<p>Hi ${escapeHtml(name || 'there')}, welcome to the platform.</p>`,
  }),
  [EMAIL_TEMPLATE.ONBOARDING_FOLLOW_UP]: ({ name }) => ({
    subject: 'Getting started with Tropis',
    html: `<p>Hi ${escapeHtml(name || 'there')}, just checking in — need a hand getting started?</p>`,
  }),
};

/**
 * The emails notification sends, rendered at send time: the recipient is
 * read then (UserService.findRecipient), so a job names a template and a
 * user and carries no address or message, and the queue and its dead-letter
 * queue hold no personal data. Which users get an email is the caller's
 * decision (the onboarding follow-up goes to active members only); a
 * template sends to whoever it is asked to, while the account exists.
 */
@Injectable()
export class NotificationTemplates {
  constructor(private readonly users: UserService) {}

  /** Whether `name` is a template, for a job queued by another release. */
  has(name: string): name is EmailTemplateName {
    return Object.hasOwn(EMAILS, name);
  }

  /**
   * The email, or null when the account was deleted before the send or has
   * no address.
   */
  async email(
    name: EmailTemplateName,
    tenantId: TenantId,
    userId: string,
  ): Promise<EmailPayload | null> {
    const recipient = await this.users.findRecipient(tenantId, userId);
    if (!recipient?.email) return null;
    return {
      to: recipient.email,
      ...EMAILS[name]({ ...recipient, email: recipient.email }),
    };
  }
}
