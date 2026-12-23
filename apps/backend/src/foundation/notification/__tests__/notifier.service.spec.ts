import type { TenantId } from '../../../kernel/keyspace';
import { NotifierService } from '../services/notifier.service';
import type { NotificationService } from '../services/notification.service';
import type { NotificationTemplates } from '../services/notification-templates';

describe('NotifierService.sendEmailNow', () => {
  const tenant = 'acme' as TenantId;
  const notifications = { sendEmail: jest.fn().mockResolvedValue(undefined) };
  const templates = { email: jest.fn() };
  const notifier = new NotifierService(
    notifications as unknown as NotificationService,
    templates as unknown as NotificationTemplates,
  );

  beforeEach(() => jest.clearAllMocks());

  it('sends the rendered email', async () => {
    const email = { to: 'a@b.test', subject: 'Hi', html: '<p/>' };
    templates.email.mockResolvedValue(email);
    await expect(
      notifier.sendEmailNow(tenant, 'u1', 'onboarding-follow-up'),
    ).resolves.toBe('sent');
    expect(notifications.sendEmail).toHaveBeenCalledWith(email);
  });

  it('skips a user who is gone', async () => {
    templates.email.mockResolvedValue(null);
    await expect(
      notifier.sendEmailNow(tenant, 'u1', 'onboarding-follow-up'),
    ).resolves.toBe('skipped');
    expect(notifications.sendEmail).not.toHaveBeenCalled();
  });

  it('refuses an address that is several recipients, sending nothing', async () => {
    templates.email.mockResolvedValue({
      to: 'a@b.test, c@d.test',
      subject: 'Hi',
      html: '<p/>',
    });
    await expect(
      notifier.sendEmailNow(tenant, 'u1', 'welcome'),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(notifications.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects when the send fails, for the caller to retry', async () => {
    templates.email.mockResolvedValue({
      to: 'a@b.test',
      subject: 'Hi',
      html: '',
    });
    notifications.sendEmail.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(
      notifier.sendEmailNow(tenant, 'u1', 'welcome'),
    ).rejects.toThrow('SMTP down');
  });
});
