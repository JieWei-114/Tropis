import { io, type Socket } from 'socket.io-client';
import { AppError } from '../../../kernel/errors';
import { toTenantId } from '../../../kernel/keyspace';
import {
  PresenceGateway,
  REALTIME_CONNECT_KEY,
} from '../gateways/presence.gateway';
import {
  eventually,
  startRealtimeApp,
  tokenOf,
  type RealtimeApp,
} from './realtime-app';

const ACME = toTenantId('acme');

interface Update {
  snapshot?: boolean;
  users?: { userId: string; state: string }[];
}

describe('PresenceGateway', () => {
  let t: RealtimeApp;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    t = await startRealtimeApp({ CORS_ORIGIN: 'https://console.example' });
  });
  afterEach(async () => {
    sockets.splice(0).forEach((s) => s.disconnect());
    await t.app.close();
  });

  const connect = (
    token: string | undefined,
    headers: Record<string, string> = {},
  ) => {
    const socket = io(`${t.url}/ws`, {
      auth: { token },
      extraHeaders: headers,
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    sockets.push(socket);
    const updates: Update[] = [];
    socket.on('presence', (u: Update) => updates.push(u));
    let gone = false;
    socket.on('disconnect', () => (gone = true));
    return { socket, updates, gone: () => gone };
  };
  const online = async () => {
    const users = await t.presence.list(ACME);
    return Object.fromEntries(users.map((u) => [u.userId, u.state]));
  };
  const audited = () =>
    t.audit.record.mock.calls.map(([entry]) => entry as { error?: string });

  it('shows an admin who is online, then each change', async () => {
    const ada = connect(tokenOf('acme', 'ada'));
    await eventually(() => t.audit.record.mock.calls.length === 1);
    const admin = connect(tokenOf('acme', 'boss', 'admin'));
    await eventually(() => admin.updates.some((u) => u.snapshot));
    expect(admin.updates.find((u) => u.snapshot)?.users).toEqual(
      expect.arrayContaining([
        { userId: 'ada', state: 'PRESENCE_STATE_ACTIVE' },
        { userId: 'boss', state: 'PRESENCE_STATE_ACTIVE' },
      ]),
    );

    admin.updates.length = 0;
    ada.socket.emit('presence.set', { state: 'PRESENCE_STATE_AWAY' });
    await eventually(() => admin.updates.length === 1);
    ada.socket.disconnect();
    await eventually(() => admin.updates.length === 2);
    expect(admin.updates).toEqual([
      { users: [{ userId: 'ada', state: 'PRESENCE_STATE_AWAY' }] },
      { users: [{ userId: 'ada', state: 'PRESENCE_STATE_OFFLINE' }] },
    ]);
  });

  // Reproduces the gap: "away" sent before the token was checked was lost.
  it('keeps what a client said while its token was verified', async () => {
    let verified!: () => void;
    const held = new Promise<void>((r) => (verified = r));
    const verify = t.verify.getMockImplementation()!;
    t.verify.mockImplementationOnce(async (token) => {
      await held;
      return verify(token);
    });
    const ada = connect(tokenOf('acme', 'ada'));
    await eventually(() => t.verify.mock.calls.length === 1);
    ada.socket.emit('presence.set', { state: 'PRESENCE_STATE_AWAY' });
    await new Promise((r) => setTimeout(r, 50));
    verified();
    await eventually(() => t.audit.record.mock.calls.length === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(await online()).toEqual({ ada: 'away' });
  });

  it('shows nobody to a member or to another tenant', async () => {
    const member = connect(tokenOf('acme', 'ada'));
    const elsewhere = connect(tokenOf('globex', 'boss', 'admin'));
    await eventually(() => elsewhere.updates.length > 0);
    connect(tokenOf('acme', 'bob'));
    await eventually(() => t.audit.record.mock.calls.length === 3);
    await t.gateway.refreshAll();
    await new Promise((r) => setTimeout(r, 100));
    expect(member.updates).toEqual([]);
    for (const { users } of elsewhere.updates) {
      expect(users).toEqual([
        { userId: 'boss', state: 'PRESENCE_STATE_ACTIVE' },
      ]);
    }
  });

  it('stops showing it to an admin who no longer is one', async () => {
    const boss = connect(tokenOf('acme', 'boss', 'admin'));
    await eventually(() => boss.updates.length > 0);
    t.verify.mockImplementation((token) =>
      Promise.resolve({
        userId: token.split('|')[1],
        email: '',
        roles: ['member'],
        tenantId: ACME,
        jti: 'j',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    );
    await t.connections.revalidate();
    await new Promise((r) => setTimeout(r, 50));
    boss.updates.length = 0;
    connect(tokenOf('acme', 'ada'));
    await eventually(() => t.audit.record.mock.calls.length === 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(boss.updates).toEqual([]);
  });

  it('writes a burst of changes once and ignores what is not the contract', async () => {
    const ada = connect(tokenOf('acme', 'ada'));
    await eventually(() => t.audit.record.mock.calls.length === 1);
    await new Promise((r) => setTimeout(r, 50));
    const set = jest.spyOn(t.presence, 'set');
    ada.socket.emit('presence.set', { state: 'PRESENCE_STATE_OFFLINE' });
    ada.socket.emit('presence.set', 'nonsense');
    ada.socket.emit('presence.set');
    for (let i = 0; i < 20; i++) {
      const state = i % 2 ? 'PRESENCE_STATE_AWAY' : 'PRESENCE_STATE_ACTIVE';
      ada.socket.emit('presence.set', { state });
    }
    await new Promise((r) => setTimeout(r, 400));
    expect(set).toHaveBeenCalledTimes(1);
    expect(await online()).toEqual({ ada: 'away' });
  });

  describe('handshake', () => {
    it.each([
      ['no token', undefined, 'UNAUTHORIZED'],
      ['an invalid token', 'nonsense', 'AUTH_TOKEN_INVALID'],
    ])('refuses %s', async (_case, token, error) => {
      const client = connect(token);
      await eventually(client.gone);
      expect(audited()).toEqual([
        expect.objectContaining({
          action: 'realtime.connect',
          actorUserId: '',
          outcome: 'error',
          error,
        }),
      ]);
      expect(await online()).toEqual({});
    });

    it('counts attempts by the hop the gateway appended, before the token costs anything', async () => {
      t.hit.mockResolvedValue({ allowed: false, resetSeconds: 30 });
      const client = connect(tokenOf('acme', 'ada'), {
        'x-forwarded-for': '6.6.6.6, 203.0.113.9',
      });
      await eventually(client.gone);
      expect(t.hit).toHaveBeenCalledWith(
        REALTIME_CONNECT_KEY.global('ip', '203.0.113.9'),
        { limit: 100, windowSeconds: 60 },
      );
      expect(t.verify).not.toHaveBeenCalled();
      expect(audited()[0].error).toBe('RATE_LIMITED');
    });

    it.each([
      ['denies it', () => Promise.resolve(false), 'FORBIDDEN'],
      [
        'cannot be asked',
        () => Promise.reject(new Error('timeout')),
        'SERVICE_UNAVAILABLE',
      ],
    ])('refuses when the policy %s', async (_case, answer, error) => {
      t.allows.mockImplementation(answer);
      const client = connect(tokenOf('acme', 'ada'));
      await eventually(client.gone);
      expect(audited()[0].error).toBe(error);
    });

    it('counts the sockets of a user with their streams, under one limit', async () => {
      await t.app.close();
      t = await startRealtimeApp({ REALTIME_MAX_CONNECTIONS_PER_USER: 1 });
      connect(tokenOf('acme', 'ada'));
      await eventually(() => t.audit.record.mock.calls.length === 1);
      const res = await fetch(`${t.url}/realtime/events`, {
        headers: { Authorization: `Bearer ${tokenOf('acme', 'ada')}` },
      });
      expect(res.status).toBe(429);
    });

    it("audits under the client's trace", async () => {
      connect(tokenOf('acme', 'ada'), {
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      });
      await eventually(() => t.audit.record.mock.calls.length === 1);
      expect(audited()[0]).toMatchObject({
        actorUserId: 'ada',
        outcome: 'success',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      });
    });
  });

  it('disconnects a socket whose session ended', async () => {
    const ada = connect(tokenOf('acme', 'ada'));
    await eventually(() => t.audit.record.mock.calls.length === 1);
    t.verify.mockRejectedValue(new AppError('AUTH_TOKEN_REVOKED'));
    await t.connections.revalidate();
    await eventually(ada.gone);
    expect(await online()).toEqual({});
  });

  it('takes its CORS origins from the validated config', () => {
    const { cors } = Reflect.getMetadata(
      'websockets:gateway_options',
      PresenceGateway,
    ) as {
      cors: {
        origin: (o: string, cb: (e: null, ok?: boolean) => void) => void;
      };
    };
    const allowed = (origin: string) => {
      let ok: boolean | undefined;
      cors.origin(origin, (_e, answer) => (ok = answer));
      return ok;
    };
    expect(allowed('https://console.example')).toBe(true);
    expect(allowed('https://evil.example')).toBe(false);
  });
});
