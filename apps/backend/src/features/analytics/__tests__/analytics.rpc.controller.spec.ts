import { toConnectError } from '../../../transport/rpc/rpc-errors';
import { AuditLogService } from '../../../common/audit/audit-log.service';
import { Test, TestingModule } from '@nestjs/testing';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type HandlerContext } from '@connectrpc/connect';
import { AnalyticsRpcController } from '../controllers/analytics.rpc.controller';
import { AnalyticsService } from '../services/analytics.service';
import { ANALYTICS_EVENT_TYPES as AnalyticsEventType } from '@tropis/shared';
import { IEventLog, IAnalyticsStats } from '../interfaces/analytics.interface';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import {
  bearer,
  rpcContextFor,
  withAuthorization,
  type RpcCalls,
} from '../../../transport/rpc/testing/rpc-test-context';
import { AuthorizationService } from '../../../transport/http/authz/authorization.service';
import { TOKEN_VERIFIER } from '../../../kernel/auth/token-verifier.port';
import {
  credentialsFor,
  signAccessToken,
} from '../../../foundation/auth/__tests__/token-fixtures';
import { POLICY } from '../../../infrastructure/policy/policy.port';
import {
  CreateEventRequestSchema,
  ListEventsRequestSchema,
  MinutelyStatsRequestSchema,
  RecentRequestSchema,
  StatsRequestSchema,
} from '../../../gen/analytics/v1/analytics_pb';
import {
  DENIED,
  policyMock,
  type PolicyMock,
} from '../../../infrastructure/policy/__tests__/policy-doubles';

const tokenFor = (tenantId = 'tenant-a') =>
  signAccessToken({ sub: 'user-1', tenantId });

const mockEvent = (overrides = {}): IEventLog => ({
  eventId: 'evt-123',
  eventType: AnalyticsEventType.PAGE_VIEW,
  userId: 'user-123',
  metadata: { page: '/home' },
  timestamp: 1700000000000,
  ...overrides,
});

const mockStats = (): IAnalyticsStats => ({
  totalEvents: 42,
  byType: [
    {
      eventType: AnalyticsEventType.PAGE_VIEW,
      count: 30,
      lastSeen: 1700000000000,
    },
    {
      eventType: AnalyticsEventType.BUTTON_CLICK,
      count: 12,
      lastSeen: 1700000001000,
    },
  ],
  cachedAt: 1700000000000,
  fromCache: false,
});

const stats = create(StatsRequestSchema);
const recent = create(RecentRequestSchema);
const event = (fields = {}) =>
  create(CreateEventRequestSchema, {
    eventType: 'page_view',
    userId: 'user-123',
    ...fields,
  });

interface AnalyticsServiceMock {
  create: jest.MockedFunction<AnalyticsService['create']>;
  getStats: jest.MockedFunction<AnalyticsService['getStats']>;
  getRecent: jest.MockedFunction<AnalyticsService['getRecent']>;
  getMinutelyStats: jest.MockedFunction<AnalyticsService['getMinutelyStats']>;
  listEvents: jest.MockedFunction<AnalyticsService['listEvents']>;
}

describe('AnalyticsRpcController', () => {
  let controller: RpcCalls<AnalyticsRpcController>;
  let analyticsService: AnalyticsServiceMock;
  let policy: PolicyMock;

  const ctx = (headers: Record<string, string> = bearer(tokenFor())) =>
    rpcContextFor(
      credentialsFor(headers.authorization?.replace(/^Bearer /, '')),
      headers,
    );

  beforeEach(async () => {
    analyticsService = {
      create: jest.fn(),
      getStats: jest.fn(),
      getRecent: jest.fn(),
      getMinutelyStats: jest.fn(),
      listEvents: jest.fn(),
    };
    policy = policyMock();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AnalyticsRpcController,
        RpcAuthzService,
        AuthorizationService,
        { provide: AnalyticsService, useValue: analyticsService },
        { provide: AuditLogService, useValue: { record: jest.fn() } },
        { provide: POLICY, useValue: policy },
        { provide: TOKEN_VERIFIER, useValue: {} },
      ],
    }).compile();

    controller = withAuthorization(
      module.get(AnalyticsRpcController),
      module.get(AuthorizationService),
    );
  });

  // ── Authorization ────────────────────────────────────────────────────────
  //
  // Every method must demand a verified token and an OPA decision. An
  // unauthorized method lets anyone on the network read event rows (with
  // userIds and metadata) and inject events into the pipeline.

  describe('authorization', () => {
    const callsWithoutToken: ((
      c: RpcCalls<AnalyticsRpcController>,
      x: HandlerContext,
    ) => Promise<unknown>)[] = [
      (c, x) => c.createEvent(event(), x),
      (c, x) => c.getStats(stats, x),
      (c, x) => c.getRecent(recent, x),
      (c, x) => c.getMinutelyStats(create(MinutelyStatsRequestSchema), x),
    ];

    it('rejects an absent token on every method, before the service runs', async () => {
      for (const call of callsWithoutToken) {
        await expect(call(controller, ctx({}))).rejects.toMatchObject({
          code: Code.Unauthenticated,
        });
      }
      for (const fn of Object.values(analyticsService)) {
        expect(fn).not.toHaveBeenCalled();
      }
    });

    it('rejects an unverifiable token instead of falling back to the default tenant', async () => {
      await expect(
        controller.getStats(stats, ctx(bearer('garbage'))),
      ).rejects.toMatchObject({ code: Code.Unauthenticated });
      expect(analyticsService.getStats).not.toHaveBeenCalled();
    });

    it('rejects a valid token whose role OPA denies', async () => {
      policy.decide.mockResolvedValue(DENIED);

      const err = await controller
        .getStats(stats, ctx())
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConnectError);
      expect((err as ConnectError).code).toBe(Code.PermissionDenied);
    });

    it('asks OPA for `write` on createEvent and `read` on the queries', async () => {
      analyticsService.create.mockResolvedValue(mockEvent());
      analyticsService.getStats.mockResolvedValue(mockStats());

      await controller.createEvent(event(), ctx());
      expect(policy.decide).toHaveBeenCalledWith(
        expect.objectContaining({
          resource: { type: 'analytics' },
          action: 'write',
        }),
      );

      await controller.getStats(stats, ctx());
      expect(policy.decide).toHaveBeenCalledWith(
        expect.objectContaining({
          resource: { type: 'analytics' },
          action: 'read',
        }),
      );
    });
  });

  // ── CreateEvent ──────────────────────────────────────────────────────────

  describe('createEvent', () => {
    it('passes metadata to the service as an object and answers it as a JSON string', async () => {
      analyticsService.create.mockResolvedValue(
        mockEvent({ metadata: { page: '/about' } }),
      );

      const res = await controller.createEvent(
        event({ metadata: '{"page":"/home"}' }),
        ctx(),
      );
      await controller.createEvent(event(), ctx());

      expect(analyticsService.create.mock.calls).toEqual([
        [
          'tenant-a',
          expect.objectContaining({
            eventType: 'page_view',
            userId: 'user-123',
            metadata: { page: '/home' },
          }),
        ],
        ['tenant-a', expect.objectContaining({ metadata: {} })],
      ]);
      expect(res.eventId).toBe('evt-123');
      expect(res.timestamp).toBe(1700000000000n);
      expect(JSON.parse(res.metadata as string)).toEqual({ page: '/about' });
    });

    // Reproduces the gap: an unknown event type was cast through, and
    // metadata that was not JSON threw from JSON.parse and answered INTERNAL.
    it.each([
      ['an unknown event type', { eventType: 'drop_table' }],
      ['metadata that is not JSON', { metadata: '{not json' }],
      ['metadata that is not an object', { metadata: '[1,2]' }],
    ])(
      'rejects %s with INVALID_ARGUMENT before the service runs',
      async (_label, extra) => {
        const err = await controller
          .createEvent(event(extra), ctx())
          .catch((e: unknown) => e);
        // As the server's errors interceptor answers it.
        expect(toConnectError(err).code).toBe(Code.InvalidArgument);
        expect(analyticsService.create).not.toHaveBeenCalled();
      },
    );
  });

  // ── GetStats ─────────────────────────────────────────────────────────────

  describe('getStats', () => {
    it("answers the token tenant's stats in the contract shape", async () => {
      analyticsService.getStats.mockResolvedValue(mockStats());

      const res = await controller.getStats(
        stats,
        ctx(bearer(tokenFor('tenant-b'))),
      );

      expect(analyticsService.getStats).toHaveBeenCalledWith('tenant-b');
      expect(res.totalEvents).toBe(42);
      expect(res.byType).toHaveLength(2);
      expect(res.byType?.[0]).toMatchObject({
        eventType: 'page_view',
        count: 30,
        lastSeen: 1700000000000n,
      });
      expect(res.fromCache).toBe(false);
    });
  });

  // ── GetRecent ────────────────────────────────────────────────────────────

  describe('getRecent', () => {
    it("answers the live feed of the token's tenant", async () => {
      analyticsService.getRecent.mockResolvedValue([
        mockEvent(),
        mockEvent({ eventId: 'evt-456' }),
      ]);

      const res = await controller.getRecent(
        recent,
        ctx(bearer(tokenFor('tenant-b'))),
      );

      expect(analyticsService.getRecent).toHaveBeenCalledWith('tenant-b');
      expect(res.events).toMatchObject([
        { eventId: 'evt-123' },
        { eventId: 'evt-456' },
      ]);
    });
  });

  // ── ListEvents ───────────────────────────────────────────────────────────

  describe('listEvents', () => {
    const list = (fields = {}) => create(ListEventsRequestSchema, fields);

    it('continues a page where the one before it ended', async () => {
      const next = { ts: 1700000000000, eventId: 'evt-123' };
      analyticsService.listEvents.mockResolvedValue({
        events: [mockEvent()],
        next,
      });

      const first = await controller.listEvents(
        list({ pageSize: 9_999, eventType: 'error' }),
        ctx(),
      );
      await controller.listEvents(
        list({ pageToken: first.nextPageToken }),
        ctx(),
      );

      expect(analyticsService.listEvents.mock.calls).toEqual([
        ['tenant-a', { eventType: 'error', userId: undefined }, 500, undefined],
        [
          'tenant-a',
          { eventType: undefined, userId: undefined },
          100,
          { ts: 1700000000000, eventId: 'evt-123' },
        ],
      ]);
    });

    it('has no next page after the last one, and refuses a token it did not issue', async () => {
      analyticsService.listEvents.mockResolvedValue({ events: [] });

      const last = await controller.listEvents(list(), ctx());

      expect(last.nextPageToken).toBe('');
      await expect(
        controller.listEvents(list({ pageToken: 'made-up' }), ctx()),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    });
  });

  // ── GetMinutelyStats ─────────────────────────────────────────────────────

  describe('getMinutelyStats', () => {
    const minutely = (minutes?: number) =>
      create(MinutelyStatsRequestSchema, minutes ? { minutes } : {});

    it('maps minutely rows, over 60 minutes by default and 24h at most', async () => {
      analyticsService.getMinutelyStats.mockResolvedValue([
        { windowMs: 1700000000000, eventType: 'page_view', count: 5 },
      ]);

      const res = await controller.getMinutelyStats(minutely(30), ctx());
      await controller.getMinutelyStats(minutely(), ctx());
      await controller.getMinutelyStats(minutely(100_000), ctx());

      expect(res.stats?.[0]).toMatchObject({
        windowMs: 1700000000000n,
        count: 5,
      });
      expect(analyticsService.getMinutelyStats.mock.calls).toEqual([
        ['tenant-a', 30],
        ['tenant-a', 60],
        ['tenant-a', 24 * 60],
      ]);
    });
  });
});
