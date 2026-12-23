import type { ConfigService } from '@nestjs/config';
import { toTenantId } from '../../../kernel/keyspace';
import type { WorkflowPort } from '../../../infrastructure/workflow/workflow.port';
import {
  ONBOARDING_TIMEOUT_MARGIN_MS,
  ONBOARDING_WORKFLOW,
} from '../constants/onboarding.constants';
import { OnboardingService } from '../services/onboarding.service';
import * as workflows from '../workflows/onboarding.workflow';

const ACME = toTenantId('acme');

describe('OnboardingService', () => {
  let port: {
    isAvailable: jest.Mock;
    start: jest.Mock;
    count: jest.Mock;
    list: jest.Mock;
    describe: jest.Mock;
  };
  let service: OnboardingService;

  beforeEach(() => {
    port = {
      describe: jest.fn(),
      isAvailable: jest.fn().mockReturnValue(true),
      start: jest
        .fn()
        .mockResolvedValue({ workflowId: 'w', alreadyStarted: false }),
      count: jest.fn().mockResolvedValue(1),
      list: jest.fn().mockResolvedValue([
        {
          workflowId: 'onboarding-u1',
          status: 'RUNNING',
          startTime: Date.UTC(2026, 8, 30, 8, 15),
          closeTime: null,
        },
      ]),
    };
    service = new OnboardingService(
      port as unknown as WorkflowPort,
      {
        getOrThrow: () => 1234,
      } as unknown as ConfigService,
    );
  });

  describe('watch', () => {
    const run = (status: string, closeTime: number | null = null) => ({
      workflowId: 'onboarding-u1',
      status,
      startTime: 0,
      closeTime,
    });
    const watched = async (signal = new AbortController().signal) => {
      const statuses: string[] = [];
      for await (const item of service.watch(ACME, 'u1', signal)) {
        statuses.push(item.status);
      }
      return statuses;
    };

    it('reports each change once and ends when the run closes', async () => {
      port.describe
        .mockResolvedValueOnce(run('RUNNING'))
        .mockResolvedValueOnce(run('RUNNING'))
        .mockResolvedValueOnce(run('COMPLETED', 1));
      expect(await watched()).toEqual(['RUNNING', 'COMPLETED']);
      expect(port.describe).toHaveBeenCalledWith(ACME, 'onboarding-u1');
    });

    it('stops asking the engine once the caller is gone', async () => {
      const abort = new AbortController();
      port.describe.mockResolvedValue(run('RUNNING'));
      setTimeout(() => abort.abort(), 50);
      expect(await watched(abort.signal)).toEqual(['RUNNING']);
      expect(port.describe).toHaveBeenCalledTimes(1);
    });
  });

  // Reproduces the leak: any signed-in user listed every tenant's
  // onboarding workflows.
  it("summarises only the tenant's executions", async () => {
    const res = await service.summary(ACME);
    expect(port.list).toHaveBeenCalledWith(ACME, ONBOARDING_WORKFLOW, 200);
    expect(port.count).toHaveBeenCalledWith(
      ACME,
      ONBOARDING_WORKFLOW,
      'running',
    );
    expect(res).toEqual({
      available: true,
      summary: { running: 1, completed: 1 },
      items: [
        {
          workflowId: 'onboarding-u1',
          userId: 'u1',
          status: 'RUNNING',
          startTime: '2026-09-30T08:15:00.000Z',
          closeTime: null,
        },
      ],
    });
  });

  it('reports unavailable with nothing listed while the engine is down', async () => {
    port.isAvailable.mockReturnValue(false);
    await expect(service.summary(ACME)).resolves.toEqual({
      available: false,
      summary: { running: 0, completed: 0 },
      items: [],
    });
    expect(port.list).not.toHaveBeenCalled();
  });

  // #39: ids only, so no address or name sits in the workflow history.
  it('starts the follow-up with a per-user id, ids only and the configured delay', async () => {
    await service.start(ACME, 'u1');
    expect(port.start).toHaveBeenCalledWith(
      ACME,
      ONBOARDING_WORKFLOW,
      [{ tenantId: ACME, userId: 'u1', delayMs: 1234 }],
      {
        workflowId: 'onboarding-u1',
        executionTimeoutMs: 1234 + ONBOARDING_TIMEOUT_MARGIN_MS,
      },
    );
  });

  // Reproduces the kill: the default 10-minute execution timeout ended the
  // workflow during a follow-up delay longer than that.
  it('outlives a follow-up delay longer than the default execution timeout', async () => {
    const delayMs = 24 * 60 * 60 * 1000;
    const long = new OnboardingService(
      port as unknown as WorkflowPort,
      { getOrThrow: () => delayMs } as unknown as ConfigService,
    );
    await long.start(ACME, 'u2');
    const [, , , options] = port.start.mock.calls[0] as [
      unknown,
      unknown,
      unknown,
      { executionTimeoutMs: number },
    ];
    expect(options.executionTimeoutMs).toBeGreaterThan(delayMs + 5 * 60 * 1000);
  });

  // Reproduces #26: the start was fire-and-forget after the event was
  // acked, so a failed start was never retried.
  it('fails when the start fails, so the event is retried', async () => {
    port.start.mockRejectedValue(new Error('down'));
    await expect(service.start(ACME, 'u1')).rejects.toThrow('down');
  });

  it('treats an execution already started under the id as done', async () => {
    port.start.mockResolvedValue({
      workflowId: 'onboarding-u1',
      alreadyStarted: true,
    });
    await expect(service.start(ACME, 'u1')).resolves.toBeUndefined();
  });
});

describe('onboarding workflow definitions', () => {
  it('implements the type the service starts', () => {
    expect(
      typeof (workflows as Record<string, unknown>)[ONBOARDING_WORKFLOW],
    ).toBe('function');
  });
});
