import { toTenantId } from '../../../kernel/keyspace';
import { Test } from '@nestjs/testing';
import { NotificationService } from '../services/notification.service';
import {
  REALTIME,
  type RealtimePort,
} from '../../../infrastructure/realtime/realtime.port';
import { JOBS } from '../../../infrastructure/jobs/jobs.port';
import { MAIL } from '../../../infrastructure/mail/mail.port';
import {
  JOB_SEND_NOTIFICATION,
  QUEUE_NOTIFICATION,
} from '../constants/notification.constants';
import { NotificationLedgerRepository } from '../repositories/notification-ledger.repository';

describe('NotificationService', () => {
  let service: NotificationService;
  let realtime: jest.Mocked<Pick<RealtimePort, 'publishToUser'>>;
  let mail: { send: jest.Mock };
  let jobs: { enqueue: jest.Mock };
  let sent: Set<string>;
  let ledger: { wasSent: jest.Mock; recordSent: jest.Mock };

  beforeEach(async () => {
    mail = { send: jest.fn().mockResolvedValue(undefined) };
    jobs = { enqueue: jest.fn().mockResolvedValue({ id: 'j' }) };

    realtime = { publishToUser: jest.fn().mockResolvedValue(undefined) };
    sent = new Set();
    ledger = {
      wasSent: jest.fn((t: string, k: string) =>
        Promise.resolve(sent.has(`${t}:${k}`)),
      ),
      recordSent: jest.fn((t: string, k: string) => {
        sent.add(`${t}:${k}`);
        return Promise.resolve();
      }),
    };

    const module = await Test.createTestingModule({
      providers: [
        NotificationService,
        { provide: JOBS, useValue: jobs },
        { provide: REALTIME, useValue: realtime },
        { provide: MAIL, useValue: mail },
        { provide: NotificationLedgerRepository, useValue: ledger },
      ],
    }).compile();

    service = module.get(NotificationService);
  });

  it('sends email through the mail port', async () => {
    await service.sendEmail({
      to: 'a@b.com',
      subject: 'Hello',
      html: '<p>Hi</p>',
    });
    expect(mail.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'a@b.com', subject: 'Hello' }),
    );
  });

  it('rejects when the mail port fails, so the job or activity is retried', async () => {
    mail.send.mockRejectedValue(new Error('SMTP error'));
    await expect(
      service.sendEmail({ to: 'x@y.com', subject: 'Fail', html: '' }),
    ).rejects.toThrow('SMTP error');
  });

  it('logs SMS stub without throwing', async () => {
    await expect(
      service.sendSms({ to: '+60123456789', body: 'Test' }),
    ).resolves.not.toThrow();
  });

  it('sends an in-app message as the contract notification push', async () => {
    await service.sendPush({
      tenantId: toTenantId('acme'),
      userId: 'u1',
      message: 'Welcome aboard',
    });
    expect(realtime.publishToUser).toHaveBeenCalledWith('acme', 'u1', {
      case: 'notification',
      value: { message: 'Welcome aboard' },
    });
  });

  it('sendAll calls all channels and does not throw on partial failure', async () => {
    mail.send.mockRejectedValue(new Error('fail'));
    await expect(
      service.sendAll({
        email: { to: 'a@b.com', subject: 'S', html: '' },
        sms: { to: '+1', body: 'msg' },
        push: {
          tenantId: toTenantId('acme'),
          userId: 'u2',
          message: 'msg',
        },
      }),
    ).resolves.not.toThrow();
    expect(realtime.publishToUser).toHaveBeenCalled();
  });

  it('enqueues a notification job on its own queue, idempotent by job id', async () => {
    const tenantId = toTenantId('acme');
    const job = {
      userId: 'u1',
      channel: 'email' as const,
      template: 'welcome',
      payload: {},
    };
    await service.enqueue(tenantId, job, 'welcome-u1');
    expect(jobs.enqueue).toHaveBeenCalledWith(
      tenantId,
      QUEUE_NOTIFICATION,
      JOB_SEND_NOTIFICATION,
      { ...job, tenantId, dedupKey: 'welcome-u1' },
      { jobId: 'welcome-u1' },
    );
    await service.enqueue(tenantId, job);
    expect(jobs.enqueue).toHaveBeenLastCalledWith(
      tenantId,
      QUEUE_NOTIFICATION,
      JOB_SEND_NOTIFICATION,
      { ...job, tenantId },
      { jobId: undefined },
    );
  });

  // Reproduces #27: the welcome email's job id stopped a second send only
  // while BullMQ still held the completed job (the last 100); a replay after
  // that sent it again.
  it('sends under a dedup key once, whatever replays the job', async () => {
    const acme = toTenantId('acme');
    const send = jest.fn().mockResolvedValue(undefined);
    await expect(service.sendOnce(acme, 'welcome-u1', send)).resolves.toBe(
      'sent',
    );
    await expect(service.sendOnce(acme, 'welcome-u1', send)).resolves.toBe(
      'already-sent',
    );
    expect(send).toHaveBeenCalledTimes(1);
    await service.sendOnce(toTenantId('globex'), 'welcome-u1', send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not record a send that failed, so the retry sends', async () => {
    const acme = toTenantId('acme');
    const send = jest
      .fn()
      .mockRejectedValueOnce(new Error('smtp down'))
      .mockResolvedValue(undefined);
    await expect(service.sendOnce(acme, 'k', send)).rejects.toThrow();
    await expect(service.sendOnce(acme, 'k', send)).resolves.toBe('sent');
  });
});
