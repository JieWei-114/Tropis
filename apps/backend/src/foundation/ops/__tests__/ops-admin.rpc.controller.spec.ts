import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { Code } from '@connectrpc/connect';
import {
  GetStackRequestSchema,
  ListAuditEntriesRequestSchema,
  ListDeadJobsRequestSchema,
  ListDeadMessagesRequestSchema,
  ListDeadOutboxRequestSchema,
  RebuildProjectionRequestSchema,
  RedriveJobRequestSchema,
  RedriveMessagesRequestSchema,
  RedriveOutboxRequestSchema,
  SkipOutboxRequestSchema,
} from '../../../gen/ops/admin/v1/ops_admin_pb';
import { shippedPolicy } from '../../../infrastructure/policy/__tests__/policy-doubles';
import { AuthorizationService } from '../../../transport/http/authz/authorization.service';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import { toConnectError } from '../../../transport/rpc/rpc-errors';
import {
  rpcContextFor,
  withAuthorization,
  type RpcCalls,
} from '../../../transport/rpc/testing/rpc-test-context';
import {
  credentialsFor,
  signAccessToken,
} from '../../auth/__tests__/token-fixtures';
import { OpsAdminRpcController } from '../controllers/ops-admin.rpc.controller';

const ROW = 'a'.repeat(24);
const TOPIC = 'user-events';
const as = (role: string) =>
  rpcContextFor(
    credentialsFor(signAccessToken({ sub: 'op-1', roles: [role] as never })),
  );
const operator = () => as('operator');
const admin = (tenantId: string) =>
  rpcContextFor(
    credentialsFor(
      signAccessToken({ sub: 'ad-1', roles: ['admin'], tenantId } as never),
    ),
  );
const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => 'ok',
    (err: unknown) => toConnectError(err).code,
  );

describe('OpsAdminRpcController', () => {
  let outbox: Record<'listDead' | 'countDead' | 'redrive' | 'skip', jest.Mock>;
  let jobs: Record<'deadJobs' | 'redriveDeadJob', jest.Mock>;
  let messaging: Record<'deadMessages' | 'redriveDeadMessages', jest.Mock>;
  let probes: { report: jest.Mock };
  let rebuilds: { start: jest.Mock };
  let audit: Record<'list' | 'actions', jest.Mock>;
  let users: { findManyByIds: jest.Mock };
  let controller: RpcCalls<OpsAdminRpcController>;

  beforeEach(async () => {
    outbox = {
      listDead: jest.fn().mockResolvedValue([]),
      countDead: jest.fn().mockResolvedValue(0),
      redrive: jest.fn().mockResolvedValue(2),
      skip: jest.fn().mockResolvedValue(1),
    };
    jobs = {
      deadJobs: jest.fn().mockResolvedValue([]),
      redriveDeadJob: jest.fn().mockResolvedValue({ queue: 'mail', id: '7' }),
    };
    messaging = {
      deadMessages: jest.fn().mockResolvedValue({ messages: [], more: false }),
      redriveDeadMessages: jest.fn().mockResolvedValue(1),
    };
    probes = {
      report: jest.fn().mockResolvedValue({ status: 'ok', details: {} }),
    };
    rebuilds = { start: jest.fn().mockResolvedValue(3) };
    audit = {
      list: jest.fn().mockResolvedValue([]),
      actions: jest.fn().mockResolvedValue(['user.update']),
    };
    users = { findManyByIds: jest.fn().mockResolvedValue([]) };
    const authorization = new AuthorizationService(await shippedPolicy(), {
      record: jest.fn(),
    } as never);
    controller = withAuthorization(
      new OpsAdminRpcController(
        outbox as never,
        jobs as never,
        messaging as never,
        probes as never,
        new RpcAuthzService({} as never, authorization),
        rebuilds as never,
        audit as never,
        users as never,
      ),
      authorization,
    );
  });

  const deadLetters = { topic: TOPIC, subscription: 'user-processor-sub' };
  const target = { case: 'id' as const, value: ROW };

  // They hold every tenant's work, so a tenant's admin may not touch them.
  it('is for operators, except the stack, which any admin may read', async () => {
    const calls = (role: string) =>
      Promise.all(
        [
          controller.listDeadOutbox(
            create(ListDeadOutboxRequestSchema),
            as(role),
          ),
          controller.redriveOutbox(
            create(RedriveOutboxRequestSchema, { target }),
            as(role),
          ),
          controller.skipOutbox(
            create(SkipOutboxRequestSchema, { target }),
            as(role),
          ),
          controller.listDeadJobs(create(ListDeadJobsRequestSchema), as(role)),
          controller.redriveJob(
            create(RedriveJobRequestSchema, { id: '7' }),
            as(role),
          ),
          controller.listDeadMessages(
            create(ListDeadMessagesRequestSchema, deadLetters),
            as(role),
          ),
          controller.redriveMessages(
            create(RedriveMessagesRequestSchema, deadLetters),
            as(role),
          ),
          controller.getStack(create(GetStackRequestSchema), as(role)),
        ].map(codeOf),
      );
    const denied = Code.PermissionDenied;
    expect(await calls('admin')).toEqual([
      ...Array.from({ length: 7 }, () => denied),
      'ok',
    ]);
    expect(await calls('member')).toEqual(
      Array.from({ length: 8 }, () => denied),
    );
    expect(outbox.redrive).not.toHaveBeenCalled();
    expect(await calls('operator')).toEqual(
      Array.from({ length: 8 }, () => 'ok'),
    );
  });

  it('lists dead events with why, never their payload', async () => {
    outbox.listDead.mockResolvedValue([
      {
        _id: { toString: () => ROW },
        aggregateId: 'u1',
        topic: TOPIC,
        attempts: 5,
        lastError: 'refused\n    at stack',
        payload: { email: 'alice@example.com' },
        event: {
          type: 'identity.user.created',
          tenantId: 'acme',
          time: new Date(0),
        },
        createdAt: new Date('2026-01-02T03:04:05Z'),
      },
    ]);
    outbox.countDead.mockResolvedValue(9);

    const res = await controller.listDeadOutbox(
      create(ListDeadOutboxRequestSchema, { pageSize: 5000 }),
      operator(),
    );

    expect(outbox.listDead).toHaveBeenCalledWith(100);
    expect(res).toMatchObject({
      totalSize: 9,
      events: [{ id: ROW, tenantId: 'acme', lastError: 'refused' }],
    });
    expect(Object.values(res.events![0])).not.toContainEqual({
      email: 'alice@example.com',
    });
  });

  it('acts on one event, or on every dead one of an aggregate', async () => {
    await controller.redriveOutbox(
      create(RedriveOutboxRequestSchema, { target }),
      operator(),
    );
    expect(outbox.redrive).toHaveBeenCalledWith({ id: ROW });
    const res = await controller.skipOutbox(
      create(SkipOutboxRequestSchema, {
        target: { case: 'aggregateId', value: 'u1' },
      }),
      operator(),
    );
    expect(outbox.skip).toHaveBeenCalledWith({ aggregateId: 'u1' });
    expect(res.count).toBe(1);
  });

  // An empty selector must never reach a query that updates rows.
  it.each([
    ['no target', {}],
    ['a malformed id', { target: { case: 'id' as const, value: 'x' } }],
    [
      'an empty aggregate',
      { target: { case: 'aggregateId' as const, value: '' } },
    ],
  ])('refuses to redrive with %s', async (_label, request) => {
    expect(
      await codeOf(
        controller.redriveOutbox(
          create(RedriveOutboxRequestSchema, request),
          operator(),
        ),
      ),
    ).toBe(Code.InvalidArgument);
    expect(outbox.redrive).not.toHaveBeenCalled();
  });

  it('redrives a job, and says when there is none', async () => {
    const redrive = () =>
      controller.redriveJob(
        create(RedriveJobRequestSchema, { id: '7' }),
        operator(),
      );
    await expect(redrive()).resolves.toEqual({ queue: 'mail', jobId: '7' });
    jobs.redriveDeadJob.mockResolvedValue(null);
    expect(await codeOf(redrive())).toBe(Code.NotFound);
  });

  it('redrives one message unless asked for more', async () => {
    await controller.redriveMessages(
      create(RedriveMessagesRequestSchema, deadLetters),
      operator(),
    );
    expect(messaging.redriveDeadMessages).toHaveBeenCalledWith(
      TOPIC,
      { subscription: 'user-processor-sub' },
      1,
    );
  });

  // Subscribing to a topic creates it, so a typo must stop here.
  it.each([
    ['an unknown topic', { ...deadLetters, topic: 'user-event' }],
    ['a malformed subscription', { ...deadLetters, subscription: 'a/b' }],
    ['more than one call can do', { ...deadLetters, count: 101 }],
    ['nobody, and none by name', { topic: TOPIC, subscription: '' }],
  ])('refuses to redrive messages of %s', async (_label, request) => {
    expect(
      await codeOf(
        controller.redriveMessages(
          create(RedriveMessagesRequestSchema, request),
          operator(),
        ),
      ),
    ).toBe(Code.InvalidArgument);
    expect(messaging.redriveDeadMessages).not.toHaveBeenCalled();
  });

  const deadMessage = (id: string, failedAt: Date, topic: string) => ({
    id,
    topic,
    subscription: 'sub',
    eventId: `event-${id}`,
    eventType: 'x',
    tenantId: 'acme',
    reason: 'exhausted',
    error: 'no mailbox for alice@example.com',
    attempts: 11,
    failedAt,
  });

  it('lists the dead messages of every topic together, oldest first', async () => {
    const at = (minute: number) => new Date(2026, 0, 1, 0, minute);
    messaging.deadMessages.mockImplementation((topic: string) =>
      Promise.resolve({
        messages:
          topic === TOPIC
            ? [deadMessage('b', at(2), topic), deadMessage('d', at(4), topic)]
            : topic === 'audit-events'
              ? [deadMessage('a', at(1), topic), deadMessage('c', at(3), topic)]
              : [],
        more: false,
      }),
    );

    const list = (pageSize: number) =>
      controller.listDeadMessages(
        create(ListDeadMessagesRequestSchema, { pageSize }),
        operator(),
      );
    const all = await list(10);
    const page = await list(3);

    expect(all.messages!.map((m) => m.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(all.more).toBe(false);
    expect(page.messages!.map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(page.more).toBe(true);
    // What a handler threw can name somebody.
    expect(all.messages![0].error).not.toContain('alice');
  });

  describe('the audit log', () => {
    const list = (request = {}, ctx = admin('acme')) =>
      controller.listAuditEntries(
        create(ListAuditEntriesRequestSchema, request),
        ctx,
      );
    const entry = (id: string, at: number) => ({
      id,
      at,
      action: 'user.update',
      actorUserId: 'ad-1',
      target: 'u-2',
      outcome: 'error',
      error: 'alice@example.com is taken',
    });

    it("is the admin's own tenant's, and nobody else's", async () => {
      await list();
      await list({}, admin('globex'));
      expect(audit.list.mock.calls.map(([tenant]) => tenant as string)).toEqual(
        ['acme', 'globex'],
      );
      expect(users.findManyByIds.mock.calls.map(([t]) => t as string)).toEqual([
        'acme',
        'globex',
      ]);
      for (const role of ['operator', 'editor', 'viewer', 'member']) {
        expect(await codeOf(list({}, as(role)))).toBe(Code.PermissionDenied);
      }
      expect(audit.list).toHaveBeenCalledTimes(2);
    });

    it('names people, goes on where a page ended, and offers the actions once', async () => {
      audit.list.mockResolvedValue([entry('e2', 2_000), entry('e1', 1_000)]);
      users.findManyByIds.mockResolvedValue([{ id: 'ad-1', name: 'Ada' }]);

      const first = await list({ pageSize: 1 });
      const next = await list({ pageSize: 1, pageToken: first.nextPageToken });

      expect(first.entries).toHaveLength(1);
      expect(first.entries![0]).toMatchObject({
        id: 'e2',
        actorName: 'Ada',
        targetName: '',
      });
      expect(JSON.stringify(first.entries![0].error)).not.toContain('alice');
      expect(first.actions).toEqual(['user.update']);
      expect(next.actions).toEqual([]);
      expect(audit.list).toHaveBeenLastCalledWith(
        'acme',
        expect.anything(),
        expect.anything(),
        2,
        { at: 2_000, id: 'e2' },
      );
    });

    it('covers seven days unless told, and never more than a year', async () => {
      const day = (iso: string) => timestampFromDate(new Date(iso));
      await list({ endTime: day('2026-03-08T00:00:00Z') });
      expect(audit.list.mock.calls[0][1]).toEqual({
        from: new Date('2026-03-01T00:00:00Z'),
        to: new Date('2026-03-08T00:00:00Z'),
      });
      for (const [startTime, endTime] of [
        ['2024-01-01T00:00:00Z', '2026-01-01T00:00:00Z'],
        ['2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z'],
      ].map((period) => period.map(day))) {
        expect(await codeOf(list({ startTime, endTime }))).toBe(
          Code.InvalidArgument,
        );
      }
      expect(await codeOf(list({ pageToken: 'made-up' }))).toBe(
        Code.InvalidArgument,
      );
    });
  });

  it('reports the stack without probe messages', async () => {
    probes.report.mockResolvedValue({
      status: 'error',
      details: {
        documents: {
          status: 'down',
          adapter: 'mongoose',
          message: 'connect 10.0.0.5:27017',
        },
        graph: { status: 'up', adapter: 'disabled', disabled: true },
      },
    });
    const res = await controller.getStack(
      create(GetStackRequestSchema),
      as('admin'),
    );
    expect(res).toMatchObject({
      status: 'error',
      capabilities: [
        {
          name: 'documents',
          adapter: 'mongoose',
          status: 'down',
          required: true,
        },
        { name: 'graph', status: 'disabled', required: false },
      ],
    });
    expect(JSON.stringify(res)).not.toContain('10.0.0.5');
  });

  it('queues a rebuild for an operator only, and only of a known read model', async () => {
    const request = (projection: string, tenantId = '') =>
      create(RebuildProjectionRequestSchema, { projection, tenantId });

    await expect(
      controller.rebuildProjection(request('user-search'), operator()),
    ).resolves.toEqual({ tenantCount: 3 });
    await controller.rebuildProjection(
      request('user-similarity', 'acme'),
      operator(),
    );
    expect(rebuilds.start.mock.calls).toEqual([
      ['user-search', undefined],
      ['user-similarity', 'acme'],
    ]);

    // The welcome email is an effect too, but not one to repeat.
    expect(
      await codeOf(
        controller.rebuildProjection(request('user-welcome-email'), operator()),
      ),
    ).toBe(Code.InvalidArgument);
    expect(
      await codeOf(
        controller.rebuildProjection(request('user-search', 'A b'), operator()),
      ),
    ).toBe(Code.InvalidArgument);
    expect(
      await codeOf(
        controller.rebuildProjection(request('user-search'), as('admin')),
      ),
    ).toBe(Code.PermissionDenied);
    expect(rebuilds.start).toHaveBeenCalledTimes(2);
  });
});
