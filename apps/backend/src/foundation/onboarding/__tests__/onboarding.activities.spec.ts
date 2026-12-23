import type { RealtimePort } from '../../../infrastructure/realtime/realtime.port';
import type { NotifierPort } from '../../notification/interfaces/notifier.port';
import { UserStatus } from '../../user/constants/user.enums';
import type { UserService } from '../../user/services/user.service';
import { OnboardingActivities } from '../workflows/onboarding.activities';

const ada = {
  email: 'ada@example.com',
  name: 'Ada',
  status: UserStatus.ACTIVE,
};

function activities(
  sendEmailNow: jest.Mock,
  user: Record<string, unknown> | null = ada,
) {
  const realtime = {
    publishToUser: jest.fn().mockResolvedValue(undefined),
  };
  const users = { findRecipient: jest.fn().mockResolvedValue(user) };
  return {
    users,
    realtime,
    acts: new OnboardingActivities(
      { sendEmailNow } as unknown as NotifierPort,
      realtime as unknown as RealtimePort,
      users as unknown as UserService,
    ),
  };
}

const input = { tenantId: 'acme', userId: 'u1' };

describe('OnboardingActivities.sendFollowUpEmail', () => {
  // The message and the address are notification's (its templates); the
  // activity decides who gets the follow-up.
  it('asks notification for the follow-up email of an active member', async () => {
    const sendEmailNow = jest.fn().mockResolvedValue('sent');
    const { acts, users, realtime } = activities(sendEmailNow);
    await acts.sendFollowUpEmail(input);
    expect(users.findRecipient).toHaveBeenCalledWith('acme', 'u1');
    expect(sendEmailNow).toHaveBeenCalledWith(
      'acme',
      'u1',
      'onboarding-follow-up',
    );
    expect(realtime.publishToUser).toHaveBeenCalled();
  });

  // Reproduces #39: the follow-up went to the address captured at sign-up,
  // even after the account was deleted or blocked.
  it.each([
    ['deleted', null],
    ['inactive', { ...ada, status: UserStatus.INACTIVE }],
  ])('sends nothing to a %s account', async (_case, user) => {
    const sendEmailNow = jest.fn().mockResolvedValue('sent');
    await activities(sendEmailNow, user).acts.sendFollowUpEmail(input);
    expect(sendEmailNow).not.toHaveBeenCalled();
  });

  it('pushes no toast when notification sent nothing (deleted meanwhile)', async () => {
    const sendEmailNow = jest.fn().mockResolvedValue('skipped');
    const { acts, realtime } = activities(sendEmailNow);
    await acts.sendFollowUpEmail(input);
    expect(realtime.publishToUser).not.toHaveBeenCalled();
  });

  it('rejects when the email is not sent, so the engine retries the activity', async () => {
    const sendEmailNow = jest.fn().mockRejectedValue(new Error('SMTP down'));
    await expect(
      activities(sendEmailNow).acts.sendFollowUpEmail(input),
    ).rejects.toThrow('SMTP down');
  });
});
