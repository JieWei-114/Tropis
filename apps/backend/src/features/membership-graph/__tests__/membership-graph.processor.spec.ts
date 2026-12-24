import type { EventEnvelope } from '@tropis/contracts-events';
import { toTenantId } from '../../../kernel/keyspace';
import { InMemoryDedupAdapter } from '../../../infrastructure/dedup/__tests__/in-memory-dedup.adapter';
import { consumerHarness } from '../../../infrastructure/messaging/__tests__/consumer-harness';
import { USER_EVENTS } from '../../../foundation/user/constants/user.constants';
import { MembershipGraphProcessor } from '../processors/membership-graph.processor';
import type { MembershipGraphService } from '../services/membership-graph.service';

const ACME = toTenantId('acme');

const envelope = (type: string, id: string): EventEnvelope => ({
  specversion: '1.0',
  id,
  type,
  source: '/test',
  time: new Date(0).toISOString(),
  datacontenttype: 'application/json',
  schemaversion: '1',
  tenantid: ACME,
  data: undefined,
});

describe('MembershipGraphProcessor', () => {
  let membership: jest.Mocked<
    Pick<
      MembershipGraphService,
      'isEnabled' | 'ensureSchema' | 'recordMember' | 'removeMember'
    >
  >;
  let broker: { subscribe: jest.Mock };
  let deliver: ReturnType<typeof consumerHarness>['deliver'];
  let processor: MembershipGraphProcessor;
  let start: () => Promise<void>;
  let stop: () => void;

  beforeEach(() => {
    membership = {
      isEnabled: jest.fn().mockResolvedValue(true),
      ensureSchema: jest.fn().mockResolvedValue(undefined),
      recordMember: jest.fn().mockResolvedValue(true),
      removeMember: jest.fn().mockResolvedValue(undefined),
    };
    const h = consumerHarness(new InMemoryDedupAdapter());
    broker = { subscribe: h.subscribe };
    deliver = h.deliver;
    start = () => h.register(processor);
    stop = () => h.handlers.onModuleDestroy();
    processor = new MembershipGraphProcessor(
      membership as unknown as MembershipGraphService,
      h.idempotency,
    );
  });

  const handle = async (body: unknown, env: EventEnvelope) => {
    if (!broker.subscribe.mock.calls.length) await start();
    return deliver(body, env);
  };

  it('does not subscribe when the graph capability is disabled', async () => {
    membership.isEnabled.mockResolvedValue(false);
    await start();
    expect(membership.ensureSchema).not.toHaveBeenCalled();
    expect(broker.subscribe).not.toHaveBeenCalled();
  });

  it('creates the uniqueness constraints, then subscribes on its own key_shared subscription', async () => {
    await start();
    expect(membership.ensureSchema.mock.invocationCallOrder[0]).toBeLessThan(
      broker.subscribe.mock.invocationCallOrder[0],
    );
    expect(broker.subscribe).toHaveBeenCalledWith(
      expect.stringContaining('user-events'),
      'membership-graph-sub',
      expect.any(Function),
      { type: 'key_shared' },
    );
  });

  // Reproduces the gap: a graph that was down at boot threw out of init and
  // put the whole worker in a crash loop.
  it('keeps the worker up and subscribes once the constraints can be created', async () => {
    jest.useFakeTimers();
    try {
      membership.ensureSchema.mockRejectedValueOnce(new Error('neo4j down'));
      await expect(start()).resolves.toBeUndefined();
      expect(broker.subscribe).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1000);
      expect(membership.ensureSchema).toHaveBeenCalledTimes(2);
      expect(broker.subscribe).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops retrying once the module is destroyed', async () => {
    jest.useFakeTimers();
    try {
      membership.ensureSchema.mockRejectedValue(new Error('neo4j down'));
      await start();
      stop();
      await jest.advanceTimersByTimeAsync(120_000);
      expect(membership.ensureSchema).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('projects user events, current and legacy names, and no other type', async () => {
    await handle(
      { userId: 'u2', tenantId: 'acme', invitedBy: 'u1' },
      envelope(USER_EVENTS.CREATED, 'e1'),
    );
    await handle({ userId: 'u4' }, envelope(USER_EVENTS.DELETED, 'e3'));
    await handle({ userId: 'u7' }, envelope('user.created', 'e6'));
    await handle({ userId: 'u7' }, envelope('user.deleted', 'e7'));
    await handle({ userId: 'u8' }, envelope('user.account.created', 'e8'));

    expect(membership.recordMember.mock.calls).toEqual([
      [ACME, { userId: 'u2', invitedBy: 'u1' }],
      [ACME, { userId: 'u7', invitedBy: undefined }],
    ]);
    expect(membership.removeMember.mock.calls).toEqual([
      [ACME, 'u4'],
      [ACME, 'u7'],
    ]);
  });

  it('applies an event once, releasing the claim on failure so it is redelivered', async () => {
    const env = envelope(USER_EVENTS.UPDATED, 'e5');
    membership.recordMember.mockRejectedValueOnce(new Error('graph down'));

    await expect(handle({ userId: 'u6' }, env)).rejects.toThrow('graph down');
    await handle({ userId: 'u6' }, env);
    await handle({ userId: 'u6' }, env);

    expect(membership.recordMember).toHaveBeenCalledTimes(2);
  });
});
