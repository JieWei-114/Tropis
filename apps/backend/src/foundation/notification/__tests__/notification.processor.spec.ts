import { Reflector } from '@nestjs/core';
import { toTenantId } from '../../../kernel/keyspace';
import { JOB_HANDLER_METADATA } from '../../../infrastructure/jobs/job-handler.decorator';
import {
  JOB_SEND_NOTIFICATION,
  QUEUE_NOTIFICATION,
} from '../constants/notification.constants';
import { NotificationProcessor } from '../processors/notification.processor';
import type { NotificationService } from '../services/notification.service';
import { NotificationTemplates } from '../services/notification-templates';
import type { UserService } from '../../user/services/user.service';

describe('NotificationProcessor', () => {
  const notifications = {
    sendEmail: jest.fn().mockResolvedValue(undefined),
    sendSms: jest.fn().mockResolvedValue(undefined),
    sendPush: jest.fn().mockResolvedValue(undefined),
    sendOnce: jest.fn((_t: string, _k: string, send: () => Promise<void>) =>
      send(),
    ),
  };
  const users = { findRecipient: jest.fn() };
  const templates = new NotificationTemplates(users as unknown as UserService);
  const processor = new NotificationProcessor(
    notifications as unknown as NotificationService,
    templates,
  );
  const job = (channel: string, payload: Record<string, unknown>) => ({
    id: '1',
    name: JOB_SEND_NOTIFICATION,
    attemptsMade: 0,
    tenantId: toTenantId('acme'),
    data: {
      tenantId: 'acme',
      userId: 'u1',
      channel,
      template: 'welcome',
      payload,
    } as never,
  });

  beforeEach(() => jest.clearAllMocks());

  it('is the job handler of the notification queue', () => {
    expect(
      new Reflector().get(JOB_HANDLER_METADATA, NotificationProcessor),
    ).toBe(QUEUE_NOTIFICATION);
  });

  it('renders an email job from its template when it is sent', async () => {
    users.findRecipient.mockResolvedValue({ email: 'a@b.test', name: 'Ada' });

    await processor.process(job('email', {}));

    expect(users.findRecipient).toHaveBeenCalledWith('acme', 'u1');
    expect(notifications.sendEmail).toHaveBeenCalledWith({
      to: 'a@b.test',
      subject: 'Welcome!',
      html: '<p>Hi Ada, welcome to the platform.</p>',
    });
  });

  it('completes without sending when the template finds no recipient any more', async () => {
    users.findRecipient.mockResolvedValue(null);
    await expect(processor.process(job('email', {}))).resolves.toBeUndefined();
    expect(notifications.sendEmail).not.toHaveBeenCalled();
  });

  it('fails, to be retried, an email job whose template this release lacks', async () => {
    const unknown = job('email', {});
    (unknown.data as { template: string }).template = 'farewell';
    await expect(processor.process(unknown)).rejects.toThrow(
      'Unknown email template "farewell"',
    );
  });

  it('still sends an email job of the previous shape, address in the job', async () => {
    await processor.process(job('email', { to: 'a@b.test', subject: 'Hi' }));
    expect(notifications.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'a@b.test', subject: 'Hi' }),
    );
  });

  it('routes sms and in-app jobs to their channels', async () => {
    await processor.process(job('sms', { to: '+1' }));
    await processor.process(job('in-app', { message: 'Welcome aboard' }));
    expect(notifications.sendSms).toHaveBeenCalled();
    expect(notifications.sendPush).toHaveBeenCalledWith({
      tenantId: 'acme',
      userId: 'u1',
      message: 'Welcome aboard',
    });
  });

  it('falls back to the template name when an in-app job has no message', async () => {
    await processor.process(job('in-app', {}));
    expect(notifications.sendPush).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'welcome' }),
    );
  });

  it('fails the attempt when sending throws, so the job is retried', async () => {
    notifications.sendSms.mockRejectedValueOnce(new Error('down'));
    await expect(processor.process(job('sms', { to: '+1' }))).rejects.toThrow(
      'down',
    );
  });

  it('fails an email job to more than one address permanently, sending nothing', async () => {
    await expect(
      processor.process(job('email', { to: 'a@b.test, c@d.test' })),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(notifications.sendEmail).not.toHaveBeenCalled();
  });

  it('sends a job with a dedup key through the ledger', async () => {
    await processor.process({
      ...job('email', { to: 'a@b.test' }),
      data: {
        tenantId: 'acme',
        userId: 'u1',
        channel: 'email',
        template: 'welcome',
        payload: { to: 'a@b.test' },
        dedupKey: 'welcome-u1',
      },
    });
    expect(notifications.sendOnce).toHaveBeenCalledWith(
      'acme',
      'welcome-u1',
      expect.any(Function),
    );
    expect(notifications.sendEmail).toHaveBeenCalled();
  });

  it('completes, with a warning, a job that names no recipient or an unknown name', async () => {
    users.findRecipient.mockResolvedValue(null);
    await expect(processor.process(job('email', {}))).resolves.toBeUndefined();
    await expect(
      processor.process({ ...job('email', { to: 'a@b.test' }), name: 'other' }),
    ).resolves.toBeUndefined();
    expect(notifications.sendEmail).not.toHaveBeenCalled();
  });
});
