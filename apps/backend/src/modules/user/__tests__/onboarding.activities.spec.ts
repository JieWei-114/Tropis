import type { RealtimePort } from '../../../infrastructure/realtime/realtime.port';
import type { NotificationService } from '../../notification/services/notification.service';
import { UserStatus } from '../constants/user.enums';
import type { UserRepository } from '../repositories/user.repository';
import { OnboardingActivities } from '../workflows/onboarding.activities';

const ada = {
  email: 'ada@example.com',
  name: '<img src=x onerror=alert(1)>',
  status: UserStatus.ACTIVE,
};

function activities(
  sendEmail: jest.Mock,
  user: Record<string, unknown> | null = ada,
) {
  const realtime = {
    publishToUser: jest.fn().mockResolvedValue(undefined),
  } as unknown as RealtimePort;
  const users = { findById: jest.fn().mockResolvedValue(user) };
  return {
    users,
    acts: new OnboardingActivities(
      { sendEmail } as unknown as NotificationService,
      realtime,
      users as unknown as UserRepository,
    ),
  };
}

const input = { tenantId: 'acme', userId: 'u1' };

describe('OnboardingActivities.sendFollowUpEmail', () => {
  it("sends to the user's current address, HTML-escaping the name", async () => {
    const sendEmail = jest.fn().mockResolvedValue(undefined);
    const { acts, users } = activities(sendEmail);
    await acts.sendFollowUpEmail(input);
    expect(users.findById).toHaveBeenCalledWith('acme', 'u1');
    const [{ to, html }] = sendEmail.mock.calls[0] as [
      { to: string; html: string },
    ];
    expect(to).toBe('ada@example.com');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  // Reproduces #39: the follow-up went to the address captured at sign-up,
  // even after the account was deleted or blocked.
  it.each([
    ['deleted', null],
    ['inactive', { ...ada, status: UserStatus.INACTIVE }],
  ])('sends nothing to a %s account', async (_case, user) => {
    const sendEmail = jest.fn().mockResolvedValue(undefined);
    await activities(sendEmail, user).acts.sendFollowUpEmail(input);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('rejects when the email is not sent, so the engine retries the activity', async () => {
    const sendEmail = jest.fn().mockRejectedValue(new Error('SMTP down'));
    await expect(
      activities(sendEmail).acts.sendFollowUpEmail(input),
    ).rejects.toThrow('SMTP down');
  });
});
