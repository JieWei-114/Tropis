/**
 * @tropis/sdk/mock — a backend that runs in the page, for `vite dev --mode
 * mock`, component tests and screenshots: the console works with no database,
 * broker or server.
 *
 * It implements the generated services, so a change of contract breaks its
 * build instead of leaving it to answer what the real one no longer does. It
 * is a stand-in for the answers and not for the rules: requests are not
 * validated, and who may do what is a short copy of policy/authz.rego.
 */
import {
  create,
  toJsonString,
  type MessageInitShape,
} from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  Code,
  ConnectError,
  createConnectRouter,
  type HandlerContext,
} from '@connectrpc/connect';
import { createFetchHandler } from '@connectrpc/connect/protocol';
import {
  AnalyticsService,
  type EventResponseSchema,
} from '../gen/analytics/v1/analytics_pb';
import { AuthService } from '../gen/auth/v1/auth_pb';
import { MembershipAdminService } from '../gen/membership/admin/v1/membership_admin_pb';
import {
  MetricsAdminService,
  type MetricsExportSchema,
} from '../gen/metrics/admin/v1/metrics_admin_pb';
import { OpsAdminService } from '../gen/ops/admin/v1/ops_admin_pb';
import {
  PointsAdminService,
  type PointsEntrySchema,
} from '../gen/points/admin/v1/points_admin_pb';
import { RealtimeEventSchema } from '../gen/realtime/v1/realtime_pb';
import { TrackingService } from '../gen/tracking/v1/tracking_pb';
import {
  UserAdminService,
  type OnboardingRunSchema,
  type UserSchema,
} from '../gen/user/admin/v1/user_admin_pb';
import { UserService } from '../gen/user/v1/user_pb';

export interface MockBackendOptions {
  /** How many people the tenant has. */
  users?: number;
  /** How many events there are, 9 seconds apart. */
  events?: number;
  /** Milliseconds between pushed events; 0 pushes only what the page causes. */
  pushEveryMs?: number;
  /** Milliseconds before an answer, so loading states can be seen. */
  latencyMs?: number;
  /** Whether the membership graph is switched on, as it need not be. */
  graph?: boolean;
  /** Keeps the session over a reload, as the refresh cookie does. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

export interface MockBackend {
  /** The answer, or undefined for a request that is not to the backend. */
  handle(request: Request): Promise<Response> | undefined;
}

/** The password every seeded account has. */
export const MOCK_PASSWORD = 'Password123!';

type MockUser = MessageInitShape<typeof UserSchema> & {
  id: string;
  name: string;
  email: string;
  status: string;
  roles: string[];
};
type MockEvent = MessageInitShape<typeof EventResponseSchema> & {
  eventType: string;
};
type MockEntry = MessageInitShape<typeof PointsEntrySchema> & {
  number: number;
  change: number;
  balance: number;
};
type MockRun = MessageInitShape<typeof OnboardingRunSchema>;

const OWN = ['account:read', 'account:update', 'realtime:subscribe'];
const PERMISSIONS: Record<string, string[]> = {
  admin: [
    ...['create', 'delete', 'list', 'manage_roles', 'read', 'update'].map(
      (action) => `user:${action}`,
    ),
    'analytics:read',
    'analytics:write',
    'membership:read',
    'analytics:export',
    'points:read',
    'points:write',
    'presence:list',
    'stack:read',
  ],
  editor: ['analytics:read', 'analytics:write'],
  viewer: ['analytics:read'],
};
const EVENT_TYPES = [
  'page_view',
  'button_click',
  'api_call',
  'error',
  'purchase',
];
const PAGES = ['/analytics', '/users', '/stack', '/pricing', '/'];
const FIRST = 'Aisha Ben Chen Dewi Emma Farid Grace Hana Ivan Jun'.split(' ');
const LAST = 'Tan Lim Kumar Santos Meyer Okafor Rossi Sato Wong'.split(' ');
const SESSION_KEY = 'tropis-mock-session';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The same numbers every time, or no two screenshots would match. */
function sequence(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}

export function createMockBackend({
  users: size = 137,
  events: eventCount = 400,
  pushEveryMs = 0,
  latencyMs = 0,
  graph = true,
  storage,
}: MockBackendOptions = {}): MockBackend {
  const pick = sequence(7);
  const start = Date.now();
  let lastId = 0;
  const nextId = (prefix: string) =>
    `${prefix}-${String(++lastId).padStart(6, '0')}`;

  // ── The data ─────────────────────────────────────────────────────────────

  const person = (name: string, email: string, roles: string[]): MockUser => ({
    id: nextId('user'),
    name,
    email,
    age: 20 + pick(45),
    status: pick(12) === 0 ? 'inactive' : 'active',
    loginCount: pick(80),
    roles,
    createTime: timestampFromMs(start - pick(300) * DAY),
  });
  const seeded = (role: string) => ({
    ...person(
      `${role[0].toUpperCase()}${role.slice(1)}`,
      `${role}@example.com`,
      [role],
    ),
    status: 'active',
  });
  let users: MockUser[] = [
    ...['admin', 'editor', 'viewer', 'member'].map(seeded),
    ...Array.from({ length: Math.max(0, size - 4) }, (_, i) => {
      const first = FIRST[i % FIRST.length];
      const last = LAST[pick(LAST.length)];
      const email = `${first}.${last}.${i}@example.com`.toLowerCase();
      return person(`${first} ${last}`, email, ['member']);
    }),
  ];
  /** Who added whom: everybody four others, but some signed up themselves. */
  const invitedBy = new Map<string, string>();
  const LEFT = 'user-left'; // had an account once, and invited people
  users.forEach(({ id }, i) => {
    if (i > 0 && i % 9 !== 0) {
      invitedBy.set(id, users[Math.floor((i - 1) / 4)].id);
    }
  });
  invitedBy.set(LEFT, users[1].id);
  for (const { id } of users.slice(10, 13)) invitedBy.set(id, LEFT);
  const event = (at: number, type?: string, by?: string): MockEvent => ({
    eventId: nextId('event'),
    eventType: type ?? EVENT_TYPES[pick(EVENT_TYPES.length)],
    userId: by ?? users[pick(users.length)].id,
    metadata: JSON.stringify({ source: 'mock', page: PAGES[pick(5)] }),
    timestamp: BigInt(at),
    eventTime: timestampFromMs(at),
  });
  // Newest first.
  const events = Array.from({ length: eventCount }, (_, i) =>
    event(start - i * 9_000),
  );
  const runs = (): MockRun[] =>
    users.slice(0, 12).map((user, i) => ({
      workflowId: `onboarding-${user.id}`,
      userId: user.id,
      status: i < 2 ? 'RUNNING' : 'COMPLETED',
      startTime: timestampFromMs(start - (i + 1) * 40 * MINUTE),
      closeTime:
        i < 2 ? undefined : timestampFromMs(start - (i + 1) * 30 * MINUTE),
    }));

  // ── The session ──────────────────────────────────────────────────────────

  let session = storage?.getItem(SESSION_KEY) ?? null;
  const signIn = (user: MockUser): string => {
    session = user.id;
    storage?.setItem(SESSION_KEY, user.id);
    const now = Math.floor(Date.now() / 1000);
    const claims = { sub: user.id, iat: now, exp: now + 900 };
    return `mock.${btoa(JSON.stringify(claims))}.mock`;
  };
  const signOut = () => {
    session = null;
    storage?.removeItem(SESSION_KEY);
  };
  const byId = (id: string | null) => users.find((u) => u.id === id);
  /** Of the accounts made here; the seeded ones have MOCK_PASSWORD. */
  const passwords = new Map<string, string>();
  const byLogin = (email: string, password: string) =>
    password === (passwords.get(email) ?? MOCK_PASSWORD)
      ? users.find((u) => u.email === email && u.status === 'active')
      : undefined;
  const callerOf = (headers: Headers) => {
    const payload = headers.get('Authorization')?.split('.')[1];
    if (!payload) return undefined;
    return byId((JSON.parse(atob(payload)) as { sub: string }).sub);
  };
  const granted = (user: MockUser) =>
    [
      ...new Set([...OWN, ...user.roles.flatMap((r) => PERMISSIONS[r] ?? [])]),
    ].sort();
  const need = (ctx: HandlerContext, permission: string): MockUser => {
    const caller = callerOf(ctx.requestHeader);
    if (!caller) throw new ConnectError('Sign in first', Code.Unauthenticated);
    if (!granted(caller).includes(permission)) {
      throw new ConnectError('Permission denied', Code.PermissionDenied);
    }
    return caller;
  };
  const found = (id: string): MockUser => {
    const user = byId(id);
    if (!user) throw new ConnectError('User not found', Code.NotFound);
    return user;
  };
  const member = (userId: string) => {
    const name = byId(userId)?.name ?? '';
    return { userId, name, removed: !name };
  };
  const refuseTaken = (email: string, id?: string) => {
    if (users.some((u) => u.email === email && u.id !== id)) {
      throw new ConnectError('Email already in use', Code.AlreadyExists);
    }
  };
  const add = (
    req: {
      name: string;
      email: string;
      password: string;
      age: number;
    },
    by?: string,
  ): MockUser => {
    const { name, email, age } = req;
    refuseTaken(email);
    passwords.set(email, req.password);
    const user = { ...person(name, email, ['member']), age, loginCount: 0 };
    user.status = 'active';
    users = [user, ...users];
    if (by) invitedBy.set(user.id, by);
    push({ case: 'userCreated', value: { userId: user.id, name } });
    return user;
  };
  /** The newest picture of each person who has one. */
  const pictures = new Map<string, string>();
  /** The public service's name for the times of a user. */
  const account = ({
    createTime,
    updateTime,
    $typeName: _,
    ...u
  }: MockUser) => ({
    ...u,
    createdAt: createTime,
    updatedAt: updateTime,
  });

  const metricsExports = new Map<
    string,
    MessageInitShape<typeof MetricsExportSchema>
  >();
  const ledgers = new Map<string, MockEntry[]>();
  /** Somebody's entries, oldest first; a short history the first time. */
  const ledger = (userId: string): MockEntry[] => {
    let entries = ledgers.get(userId);
    if (!entries) {
      entries = [];
      ledgers.set(userId, entries);
      const history: [string, number, string, string][] = [
        ['granted', 500, 'reward', 'Welcome gift'],
        ['spent', 120, 'purchase', 'Coffee voucher'],
        ['granted', 80, 'correction', ''],
      ];
      history.forEach(([type, points, reason, note], i) =>
        move(
          userId,
          { type, reason, note },
          points,
          start - (20 - i * 6) * DAY,
        ),
      );
    }
    return entries;
  };
  const move = (
    userId: string,
    what: Pick<MockEntry, 'type' | 'reason' | 'note' | 'undoes'>,
    points: number,
    at = Date.now(),
  ): MockEntry => {
    const entries = ledger(userId);
    const change = what.type === 'spent' ? -points : points;
    const balance = (entries.at(-1)?.balance ?? 0) + change;
    if (balance < 0)
      throw new ConnectError(
        `Not enough points: the balance is ${balance - change}`,
        Code.FailedPrecondition,
      );
    const made: MockEntry = {
      ...what,
      number: entries.length + 1,
      change,
      balance,
      createdBy: users[0].id,
      createdAt: timestampFromMs(at),
    };
    entries.push(made);
    return made;
  };

  // ── What it pushes ───────────────────────────────────────────────────────

  type Payload = MessageInitShape<typeof RealtimeEventSchema>['payload'];
  const streams = new Set<(text: string) => void>();
  const push = (payload: Payload) => {
    const id = nextId('push');
    const message = create(RealtimeEventSchema, { id, payload });
    const data = toJsonString(RealtimeEventSchema, message);
    for (const send of streams) send(`id: ${id}\ndata: ${data}\n\n`);
  };
  const record = (made: MockEvent): MockEvent => {
    events.unshift(made);
    push({
      case: 'analyticsDigest',
      value: {
        startTime: timestampFromMs(Date.now() - 1000),
        counts: { [made.eventType]: 1 },
        sample: [
          {
            eventId: made.eventId,
            eventType: made.eventType,
            userId: made.userId,
            metadata: { source: 'mock' },
            eventTime: made.eventTime,
          },
        ],
      },
    });
    return made;
  };
  const openStream = (signal: AbortSignal): Response => {
    signal.throwIfAborted();
    const encoder = new TextEncoder();
    let close = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (text: string) => controller.enqueue(encoder.encode(text));
        streams.add(send);
        send(': open\n\n');
        const beat = setInterval(() => send(': still here\n\n'), 20_000);
        const live =
          pushEveryMs > 0
            ? setInterval(() => {
                record(event(Date.now()));
                push({ case: 'trackingBatch', value: { eventCount: 3 } });
              }, pushEveryMs)
            : undefined;
        close = () => {
          clearInterval(beat);
          clearInterval(live);
          streams.delete(send);
        };
        signal.addEventListener('abort', () => {
          close();
          controller.error(signal.reason);
        });
      },
      cancel: () => close(),
    });
    return new Response(body, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };

  // ── The RPC services ─────────────────────────────────────────────────────

  const counted = (types: string[]) => {
    const counts = new Map<string, number>();
    for (const type of types) counts.set(type, (counts.get(type) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]);
  };
  const router = createConnectRouter({ grpc: false, grpcWeb: false })
    .service(AuthService, {
      login({ email, password }) {
        const user = byLogin(email, password);
        if (!user) throw new ConnectError('No match', Code.Unauthenticated);
        return { accessToken: signIn(user) };
      },
      getCurrentUser(_req, ctx) {
        const caller = need(ctx, 'account:read');
        return {
          userId: caller.id,
          email: caller.email,
          roles: caller.roles,
          permissions: granted(caller),
          featuresOff: [],
        };
      },
    })
    .service(UserService, {
      signUp: (req) => account(add(req)),
      getMe: (_req, ctx) => account(need(ctx, 'account:read')),
      recordTrackingConsent(_req, ctx) {
        need(ctx, 'account:update');
        return {};
      },
    })
    .service(UserAdminService, {
      listUsers({ pageSize, pageToken }, ctx) {
        need(ctx, 'user:list');
        const from = Number(pageToken) || 0;
        const to = from + (pageSize || 20);
        return {
          users: users.slice(from, to),
          nextPageToken: to < users.length ? String(to) : '',
          totalSize: users.length,
        };
      },
      getUser({ id }, ctx) {
        need(ctx, 'user:read');
        return found(id);
      },
      searchUsers({ query, pageSize }, ctx) {
        need(ctx, 'user:list');
        const text = query.toLowerCase();
        const matches = users.filter((u) =>
          `${u.name} ${u.email}`.toLowerCase().includes(text),
        );
        return { users: matches.slice(0, pageSize || 20) };
      },
      listSimilarUsers({ userId, pageSize }, ctx) {
        need(ctx, 'user:read');
        const age = found(userId).age ?? 0;
        const others = users.filter((u) => u.id !== userId);
        others.sort(
          (a, b) => Math.abs((a.age ?? 0) - age) - Math.abs((b.age ?? 0) - age),
        );
        return { users: others.slice(0, pageSize || 5) };
      },
      listUserPoints(_req, ctx) {
        need(ctx, 'user:list');
        return {
          points: users.map((u) => ({
            userId: u.id,
            name: u.name,
            status: u.status,
            x: ((u.age ?? 0) - 42) / 25,
            y: ((u.loginCount ?? 0) - 40) / 45,
          })),
        };
      },
      createUser(req, ctx) {
        return add(req, need(ctx, 'user:create').id);
      },
      updateUser(req, ctx) {
        need(ctx, 'user:update');
        const user = found(req.id);
        if (req.email) refuseTaken(req.email, req.id);
        for (const path of req.updateMask?.paths ?? []) {
          if (path === 'name') user.name = req.name;
          if (path === 'email') user.email = req.email;
          if (path === 'age') user.age = req.age;
          if (path === 'status') user.status = req.status;
        }
        user.updateTime = timestampFromMs(Date.now());
        return user;
      },
      deleteUser({ id }, ctx) {
        need(ctx, 'user:delete');
        found(id);
        users = users.filter((u) => u.id !== id);
        return {};
      },
      setUserRoles({ id, roles }, ctx) {
        need(ctx, 'user:manage_roles');
        const user = found(id);
        const admins = users.filter((u) => u.roles.includes('admin'));
        if (
          admins.length === 1 &&
          admins[0] === user &&
          !roles.includes('admin')
        )
          throw new ConnectError(
            'The last admin of a tenant cannot be removed.',
            Code.FailedPrecondition,
          );
        user.roles = roles;
        return user;
      },
      listOnboarding(_req, ctx) {
        need(ctx, 'user:list');
        return { available: true, running: 2, completed: 10, runs: runs() };
      },
      async *watchOnboarding({ userId }, ctx) {
        need(ctx, 'user:read');
        const run = runs().find((r) => r.userId === userId);
        if (!run) throw new ConnectError('No run', Code.NotFound);
        yield run;
        await new Promise((resolve) =>
          ctx.signal.addEventListener('abort', resolve, { once: true }),
        );
      },
    })
    .service(AnalyticsService, {
      createEvent({ eventType, userId }, ctx) {
        need(ctx, 'analytics:write');
        return record(event(Date.now(), eventType, userId));
      },
      getStats(_req, ctx) {
        need(ctx, 'analytics:read');
        return {
          totalEvents: events.length,
          byType: counted(events.map((e) => e.eventType)).map(
            ([eventType, count]) => ({
              eventType,
              count,
              lastSeenTime: events.find((e) => e.eventType === eventType)
                ?.eventTime,
            }),
          ),
          cacheTime: timestampFromMs(Date.now()),
        };
      },
      getRecent(_req, ctx) {
        need(ctx, 'analytics:read');
        return { events: events.slice(0, 30) };
      },
      listEvents({ pageSize, pageToken, eventType, userId }, ctx) {
        need(ctx, 'analytics:read');
        const matches = events.filter(
          (e) =>
            (!eventType || e.eventType === eventType) &&
            (!userId || e.userId === userId),
        );
        // After the event a page ended with, as new ones come in on top.
        const from = pageToken
          ? matches.findIndex((e) => e.eventId === pageToken) + 1
          : 0;
        const page = matches.slice(from, from + (pageSize || 100));
        return {
          events: page,
          nextPageToken:
            from + page.length < matches.length
              ? (page.at(-1)?.eventId ?? '')
              : '',
        };
      },
      getMinutelyStats({ minutes }, ctx) {
        need(ctx, 'analytics:read');
        const from = Date.now() - (minutes || 60) * MINUTE;
        const windows = events
          .filter((e) => Number(e.timestamp) >= from)
          .map((e) => {
            const at = Number(e.timestamp);
            return `${at - (at % MINUTE)} ${e.eventType}`;
          });
        return {
          stats: counted(windows)
            .map(([key, count]) => {
              const [at, eventType] = key.split(' ');
              return {
                eventType,
                count,
                windowMs: BigInt(at),
                windowStartTime: timestampFromMs(Number(at)),
              };
            })
            .sort((a, b) => Number(a.windowMs - b.windowMs)),
        };
      },
    })
    .service(TrackingService, {
      getInsights({ days }, ctx) {
        need(ctx, 'analytics:read');
        return {
          topPages: PAGES.map((page, i) => ({ page, count: 940 - i * 170 })),
          eventsByName: ['page.view', 'nav.click', 'button.click'].map(
            (eventName, i) => ({ eventName, count: 1200 - i * 380 }),
          ),
          dailyUniques: Array.from({ length: days || 7 }, (_, i) => ({
            day: new Date(start - i * DAY).toISOString().slice(0, 10),
            uniques: 140 - i * 9,
          })),
          funnel: ['page.view', 'nav.click', 'user.login'].map((step, i) => ({
            step,
            users: [420, 180, 96][i],
          })),
        };
      },
    })
    .service(OpsAdminService, {
      getStack(_req, ctx) {
        need(ctx, 'stack:read');
        const capability = (name: string, adapter: string, status = 'up') => ({
          name,
          adapter,
          status,
          required: name === 'documents',
        });
        return {
          role: 'mock',
          status: 'ok',
          capabilities: [
            capability('documents', 'mongo'),
            capability('cache', 'redis'),
            capability('relational', 'postgres'),
            capability('search', 'elasticsearch'),
            capability('olap', 'clickhouse'),
            capability('messaging', 'pulsar'),
            capability('objects', 's3'),
            capability('policy', 'opa-wasm'),
            capability('workflow', 'temporal'),
            capability('kv', 'aerospike', 'down'),
            capability('vector', 'pgvector'),
          ],
        };
      },
    })
    .service(MembershipAdminService, {
      listMembers({ invitedBy: inviter, pageSize, pageToken }, ctx) {
        need(ctx, 'membership:read');
        if (!graph) return { available: false };
        const ids = inviter
          ? [...invitedBy].filter(([, by]) => by === inviter).map(([id]) => id)
          : users.map((u) => u.id);
        ids.sort();
        const from = Number(pageToken) || 0;
        const to = from + (pageSize || 20);
        return {
          available: true,
          members: ids.slice(from, to).map(member),
          nextPageToken: to < ids.length ? String(to) : '',
        };
      },
      getInvitationChain({ userId }, ctx) {
        need(ctx, 'membership:read');
        if (!graph) return { available: false };
        found(userId);
        const inviters: string[] = [];
        let next = invitedBy.get(userId);
        while (next && inviters.length < 10) {
          inviters.push(next);
          next = invitedBy.get(next);
        }
        return {
          available: true,
          member: member(userId),
          inviters: inviters.map(member),
          more: next !== undefined,
        };
      },
    })
    .service(PointsAdminService, {
      getPointsAccount({ userId, at }, ctx) {
        need(ctx, 'points:read');
        const until = at ? Number(at.seconds) : Infinity;
        const entries = ledger(userId).filter(
          (e) => Number(e.createdAt?.seconds) <= until,
        );
        return {
          userId,
          balance: entries.at(-1)?.balance ?? 0,
          entryCount: entries.length,
          lastEntryAt: entries.at(-1)?.createdAt,
        };
      },
      listPointsEntries({ userId, pageSize, pageToken }, ctx) {
        need(ctx, 'points:read');
        const entries = ledger(userId);
        const to = pageToken ? Number(pageToken) : entries.length;
        const from = Math.max(0, to - (pageSize || 20));
        return {
          entries: entries.slice(from, to).reverse(),
          nextPageToken: from > 0 ? String(from) : '',
        };
      },
      grantPoints({ userId, points, reason, note }, ctx) {
        need(ctx, 'points:write');
        return move(userId, { type: 'granted', reason, note }, points);
      },
      spendPoints({ userId, points, reason, note }, ctx) {
        need(ctx, 'points:write');
        return move(userId, { type: 'spent', reason, note }, points);
      },
      reversePointsEntry({ userId, number, note }, ctx) {
        need(ctx, 'points:write');
        const entry = ledger(userId)[number - 1];
        if (!entry) throw new ConnectError('No such entry', Code.NotFound);
        const made = move(
          userId,
          { type: 'reversed', note, undoes: number },
          -entry.change,
        );
        entry.undoneBy = made.number;
        return made;
      },
    })
    .service(MetricsAdminService, {
      createMetricsExport({ metric, firstDay, lastDay }, ctx) {
        const caller = need(ctx, 'analytics:export');
        const made = {
          id: (metricsExports.size + 1).toString(16).padStart(24, '0'),
          metric,
          firstDay,
          lastDay,
          status: 'pending',
          createdBy: caller.id,
          createTime: timestampFromMs(Date.now()),
          expireTime: timestampFromMs(Date.now() + 7 * DAY),
        };
        // Ready by the time it is first read.
        metricsExports.set(made.id, {
          ...made,
          status: 'ready',
          rowCount: 1,
          downloadUrl: `data:text/csv,${encodeURIComponent('day\r\n' + firstDay + '\r\n')}`,
          finishTime: made.createTime,
        });
        return made;
      },
      getMetricsExport({ id }, ctx) {
        need(ctx, 'analytics:export');
        const found = metricsExports.get(id);
        if (!found) throw new ConnectError('No such export', Code.NotFound);
        return found;
      },
    });
  const rpcs = new Map(
    router.handlers.map((h) => [h.requestPath, createFetchHandler(h)]),
  );

  // ── REST ─────────────────────────────────────────────────────────────────

  const refused = (status: number, code: string, title: string) =>
    Response.json(
      { type: 'about:blank', title, status, code },
      { status, headers: { 'Content-Type': 'application/problem+json' } },
    );
  const rest = async (path: string, request: Request): Promise<Response> => {
    switch (path) {
      case 'auth/login': {
        const { email, password } = (await request.json()) as {
          email: string;
          password: string;
        };
        const user = byLogin(email, password);
        return user
          ? Response.json({ accessToken: signIn(user) })
          : refused(
              401,
              'AUTH_INVALID_CREDENTIALS',
              'Email or password is incorrect.',
            );
      }
      case 'auth/refresh': {
        const user = byId(session);
        return user
          ? Response.json({ accessToken: signIn(user) })
          : refused(401, 'UNAUTHENTICATED', 'No session.');
      }
      case 'auth/logout':
        signOut();
        return new Response(null, { status: 204 });
      case 'health':
        return Response.json({ status: 'ok' });
      case 'realtime/events':
        return callerOf(request.headers)
          ? openStream(request.signal)
          : refused(401, 'UNAUTHENTICATED', 'Sign in first.');
      default:
        if (/^users\/[^/]+\/avatar(-url)?$/.test(path)) {
          const id = path.split('/')[1];
          if (request.method === 'POST') {
            const file = (await request.formData()).get('file') as File;
            pictures.set(id, URL.createObjectURL(file));
          }
          return Response.json({ url: pictures.get(id) ?? null });
        }
        // Tracking, telemetry: taken and forgotten.
        return new Response(null, { status: 202 });
    }
  };

  return {
    handle(request) {
      const { pathname } = new URL(request.url);
      const rpc = rpcs.get(pathname);
      const answer = rpc
        ? () => rpc(request)
        : pathname.startsWith('/api/')
          ? () => rest(pathname.slice('/api/'.length), request)
          : undefined;
      if (!answer) return undefined;
      if (latencyMs === 0) return answer();
      return new Promise((resolve) => setTimeout(resolve, latencyMs)).then(
        answer,
      );
    },
  };
}
