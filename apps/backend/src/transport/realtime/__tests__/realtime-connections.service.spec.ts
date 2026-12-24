import type { ConfigService } from '@nestjs/config';
import type { AuditLogService } from '../../../common/audit/audit-log.service';
import { LocalRealtimeAdapter } from '../../../infrastructure/realtime/adapters/local/local-realtime.adapter';
import { toTenantId } from '../../../kernel/keyspace';
import {
  signAccessToken,
  testTokenVerifier,
  type TestVerifier,
} from '../../../foundation/auth/__tests__/token-fixtures';
import { TOKEN_REVOKED_KEY } from '../../../foundation/auth/constants/auth.constants';
import {
  UserRole,
  UserStatus,
} from '../../../foundation/user/constants/user.enums';
import { AppError } from '../../../kernel/errors';
import {
  REVALIDATE_CONCURRENCY,
  RealtimeConnections,
} from '../services/realtime-connections.service';

describe('RealtimeConnections', () => {
  let t: TestVerifier;
  let audit: { record: jest.Mock };
  let feed: LocalRealtimeAdapter;
  let connections: RealtimeConnections;

  const create = (limits: { max?: number; perUser?: number } = {}) =>
    new RealtimeConnections(
      t.verifier,
      feed,
      audit as unknown as AuditLogService,
      {
        getOrThrow: (key: string) =>
          key === 'REALTIME_MAX_CONNECTIONS'
            ? (limits.max ?? 1000)
            : (limits.perUser ?? 1000),
      } as unknown as ConfigService,
    );

  /** Lets a client in on a real token. */
  const open = async (
    claims: Record<string, unknown> = {},
    expiresIn?: number,
  ) => {
    const token = signAccessToken(claims, { expiresIn });
    const principal = await t.verifier.verify(token);
    const end = jest.fn();
    const onRolesChanged = jest.fn();
    const connection = connections.admit({
      transport: 'sse',
      principal,
      token,
      traceId: 'trace-1',
      end,
      onRolesChanged,
    });
    return { ...connection, end, onRolesChanged };
  };

  beforeEach(() => {
    jest.useRealTimers();
    t = testTokenVerifier();
    audit = { record: jest.fn() };
    feed = new LocalRealtimeAdapter();
    connections = create();
  });

  it('refuses a user past their share, and lets them back in once one closes', async () => {
    connections = create({ perUser: 2 });
    const first = await open({ sub: 'greedy' });
    await open({ sub: 'greedy' });

    await expect(open({ sub: 'greedy' })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    await expect(open({ sub: 'someone-else' })).resolves.toBeDefined();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'realtime.connect',
        actorUserId: 'greedy',
        outcome: 'error',
        error: 'RATE_LIMITED',
      }),
    );

    first.release();
    first.release(); // a second release frees nothing more
    await expect(open({ sub: 'greedy' })).resolves.toBeDefined();
    await expect(open({ sub: 'greedy' })).rejects.toThrow();
  });

  it('refuses everyone, retryably, when the process is full', async () => {
    connections = create({ max: 1 });
    await open({ sub: 'a' });
    await expect(open({ sub: 'b' })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  // Reproduces the gap: the token was checked only at connect and by a
  // 60 s sweep, so a connection stayed open past its token's expiry.
  it('ends a connection when its token expires', async () => {
    jest.useFakeTimers({ now: Date.now() });
    const { end } = await open({}, 5);
    jest.advanceTimersByTime(3_900);
    expect(end).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1_100);
    expect(end).toHaveBeenCalled();
  });

  // Waiting for the sweep leaves a suspended tenant's users connected for a minute.
  it("ends a tenant's connections when told to, and nobody else's", async () => {
    const mine = await open();
    const { tenantId } = await t.verifier.verify(signAccessToken());
    await connections.onApplicationBootstrap();

    await feed.disconnectTenant(toTenantId('someone-else'));
    expect(mine.end).not.toHaveBeenCalled();
    await feed.disconnectTenant(tenantId);

    expect(mine.end).toHaveBeenCalledTimes(1);
    connections.onModuleDestroy();
  });

  it('ends a connection whose token was revoked, and no other', async () => {
    const revoked = await open({ jti: 'j2' });
    const other = await open();
    await t.kv.set(TOKEN_REVOKED_KEY.global('j2'), true, { ttlSeconds: 60 });
    await connections.revalidate();
    expect(revoked.end).toHaveBeenCalled();
    expect(other.end).not.toHaveBeenCalled();
  });

  it('keeps connections while the session cannot be checked', async () => {
    const { end } = await open();
    jest
      .spyOn(t.verifier, 'verify')
      .mockRejectedValue(new AppError('SERVICE_UNAVAILABLE'));
    await connections.revalidate();
    expect(end).not.toHaveBeenCalled();
  });

  it('tells a connection once when the roles of its user changed', async () => {
    const { onRolesChanged, end } = await open();
    t.members.findMember.mockResolvedValue({
      status: UserStatus.ACTIVE,
      roles: [UserRole.MEMBER],
      tokenVersion: 0,
    });
    await connections.revalidate();
    await connections.revalidate();
    expect(onRolesChanged).toHaveBeenCalledTimes(1);
    expect(onRolesChanged).toHaveBeenCalledWith(
      expect.objectContaining({ roles: [UserRole.MEMBER] }),
    );
    expect(end).not.toHaveBeenCalled();
  });

  it('re-verifies a bounded number at once', async () => {
    for (let i = 0; i < REVALIDATE_CONCURRENCY * 2; i += 1) {
      await open({ sub: `user-${i}` });
    }
    let active = 0;
    let peak = 0;
    jest.spyOn(t.verifier, 'verify').mockImplementation(async () => {
      peak = Math.max(peak, (active += 1));
      await new Promise((r) => setTimeout(r, 1));
      active -= 1;
      throw new AppError('SERVICE_UNAVAILABLE');
    });
    await connections.revalidate();
    expect(peak).toBe(REVALIDATE_CONCURRENCY);
  });

  it('ends every connection on shutdown and lets no new one in', async () => {
    const [a, b] = [await open(), await open()];
    connections.closeAll();
    expect(a.end).toHaveBeenCalled();
    expect(b.end).toHaveBeenCalled();
    await expect(open()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });
});
