import type { ConfigService } from '@nestjs/config';
import { testCredentials } from '../../identity/__tests__/test-credentials';
import { Code } from '@connectrpc/connect';
import * as bcrypt from 'bcrypt';
import { toTenantId } from '../../../kernel/keyspace';
import {
  runInTenant,
  TenantContext,
} from '../../../kernel/tenant/tenant.context';
import { flagsWithout } from '../../../infrastructure/flags/__tests__/flags-with';
import { InMemoryKvAdapter } from '../../../infrastructure/kv/__tests__/in-memory-kv.adapter';
import { InMemoryRateLimitAdapter } from '../../../infrastructure/ratelimit/__tests__/in-memory-ratelimit.adapter';
import { AuthRpcController } from '../controllers/auth.rpc.controller';
import type { AuditLogService } from '../../../common/audit/audit-log.service';
import { AuthService } from '../services/auth.service';
import {
  LOCKOUT_MAX_ATTEMPTS,
  LoginLockoutService,
} from '../services/login-lockout.service';
import type { MemberDirectory } from '../../../kernel/auth/member-directory.port';
import { UserStatus } from '../../user/constants/user.enums';
import { AuthorizationService } from '../../../transport/http/authz/authorization.service';
import { shippedPolicy } from '../../../infrastructure/policy/__tests__/policy-doubles';
import type { PolicyPort } from '../../../infrastructure/policy/policy.port';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import {
  bearer,
  rpcContextFor,
  rpcTestContext,
} from '../../../transport/rpc/testing/rpc-test-context';
import type { TenantDirectory } from '../../../kernel/tenant/tenant-directory.port';
import {
  testKeyedHmac,
  testTokenKeys,
  testTokenSigner,
  activeTenant,
  signAccessToken,
  testTokenVerifier,
} from './token-fixtures';

const ACME = toTenantId('acme');

const errorCode = (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: { code?: unknown }) => e.code,
  );

describe('AuthRpcController', () => {
  let controller: AuthRpcController;
  let authz: RpcAuthzService;
  let userService: {
    findAccountByEmail: jest.Mock;
    recordLogin: jest.Mock;
  };
  let rateLimit: InMemoryRateLimitAdapter;
  let tenants: { find: jest.Mock };
  let passwordHash: string;
  let shipped: PolicyPort;

  const ctx = rpcContextFor({}, { 'x-forwarded-for': '10.0.0.1' });
  const login = (email: string, password: string, tenant = ACME) =>
    runInTenant(tenant, () =>
      controller.login({ email, password } as never, ctx),
    );

  beforeAll(async () => {
    shipped = await shippedPolicy();
    passwordHash = await bcrypt.hash('password1', 4);
  });

  beforeEach(() => {
    tenants = { find: jest.fn().mockResolvedValue(activeTenant()) };
    const kv = new InMemoryKvAdapter();
    userService = {
      findAccountByEmail: jest.fn().mockResolvedValue(null),
      recordLogin: jest.fn().mockResolvedValue(undefined),
    };
    const credentials = testCredentials();
    credentials.accounts.set('u1', { passwordHash });
    rateLimit = new InMemoryRateLimitAdapter();
    const lockout = new LoginLockoutService(rateLimit, kv);
    const auth = new AuthService(
      userService as unknown as MemberDirectory,
      testTokenSigner(),
      testTokenKeys(),
      testKeyedHmac(),
      { getOrThrow: () => '15m' } as unknown as ConfigService,
      kv,
      lockout,
      tenants as unknown as TenantDirectory,
      credentials.service,
      { record: jest.fn() } as unknown as AuditLogService,
    );
    authz = new RpcAuthzService(
      testTokenVerifier().verifier,
      new AuthorizationService(shipped, { record: jest.fn() } as never),
    );
    controller = new AuthRpcController(
      auth,
      lockout,
      authz,
      new TenantContext(),
      flagsWithout('similar-users', 'sign-up'),
    );
  });

  const activeUser = (overrides: Record<string, unknown> = {}) => ({
    id: 'u1',
    email: 'a@example.com',
    roles: ['editor'],
    tenantId: 'acme',
    status: UserStatus.ACTIVE,
    tokenVersion: 0,
    ...overrides,
  });

  it('requires a tenant', async () => {
    await expect(
      errorCode(controller.login({ email: 'a', password: 'b' } as never, ctx)),
    ).resolves.toBe('TENANT_REQUIRED');
  });

  it.each([
    ['', 'password1'],
    ['a@example.com', ''],
  ])(
    'rejects blank credentials (%p, %p) as invalid',
    async (email, password) => {
      await expect(errorCode(login(email, password))).resolves.toBe(
        'AUTH_INVALID_CREDENTIALS',
      );
      expect(userService.findAccountByEmail).not.toHaveBeenCalled();
    },
  );

  it('issues a revocable token carrying the user and tenant', async () => {
    userService.findAccountByEmail.mockResolvedValue(activeUser());

    const res = await login('a@example.com', 'password1');

    const claims = await testTokenKeys().verify(res.accessToken as string);
    expect(claims).toMatchObject({
      sub: 'u1',
      email: 'a@example.com',
      tenantId: 'acme',
    });
    expect(claims).not.toHaveProperty('roles');
    expect(typeof claims.jti).toBe('string');
    expect(userService.findAccountByEmail).toHaveBeenCalledWith(
      ACME,
      'a@example.com',
    );
    expect(userService.recordLogin).toHaveBeenCalledWith(ACME, 'u1');
  });

  // Reproduces the gap: RPC login skipped the account status check, so a
  // suspended account could still obtain a token over RPC.
  it.each([
    ['a wrong password', {}, 'wrong', 'AUTH_INVALID_CREDENTIALS'],
    [
      'an inactive account',
      { status: UserStatus.INACTIVE },
      'password1',
      'AUTH_ACCOUNT_INACTIVE',
    ],
  ])('rejects %s', async (_label, user, password, code) => {
    userService.findAccountByEmail.mockResolvedValue(activeUser(user));
    await expect(errorCode(login('a@example.com', password))).resolves.toBe(
      code,
    );
  });

  // Reproduces the gap: RPC login skipped the failed-attempt lockout.
  it('locks the account after repeated failures, even with the right password', async () => {
    userService.findAccountByEmail.mockResolvedValue(activeUser());
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i++) {
      await login('a@example.com', 'wrong').catch(() => undefined);
    }
    await expect(errorCode(login('a@example.com', 'password1'))).resolves.toBe(
      'AUTH_LOGIN_LOCKED',
    );
  });

  it('keeps lockouts per tenant', async () => {
    userService.findAccountByEmail.mockResolvedValue(activeUser());
    for (let i = 0; i < LOCKOUT_MAX_ATTEMPTS; i++) {
      await login('a@example.com', 'wrong').catch(() => undefined);
    }
    await expect(
      login('a@example.com', 'password1', toTenantId('globex')),
    ).resolves.toHaveProperty('accessToken');
  });

  describe('login rate limit', () => {
    it('rejects the 11th attempt for an email in the window before checking credentials', async () => {
      for (let i = 0; i < 10; i++) {
        await login('Same@Example.com', 'x').catch(() => undefined);
      }
      userService.findAccountByEmail.mockClear();
      await expect(errorCode(login('same@example.com', 'x'))).resolves.toBe(
        'RATE_LIMITED',
      );
      expect(userService.findAccountByEmail).not.toHaveBeenCalled();
    });

    it('fails open when the ratelimit store is down', async () => {
      jest.spyOn(rateLimit, 'hit').mockRejectedValue(new Error('down'));
      await expect(errorCode(login('a@example.com', 'x'))).resolves.toBe(
        'AUTH_INVALID_CREDENTIALS',
      );
    });
  });

  describe('getCurrentUser', () => {
    it('names the verified caller, their current roles and what those grant', async () => {
      const token = signAccessToken({ sub: 'u1', email: 'a@example.com' });
      const context = await rpcTestContext(authz, bearer(token));
      const me = await runInTenant(ACME, () =>
        controller.getCurrentUser({} as never, context),
      );
      expect(me).toMatchObject({
        userId: 'u1',
        email: 'a@example.com',
        roles: ['admin'],
      });
      expect(me.permissions).toContain('user:manage_roles');
      expect(me.permissions).not.toContain('tenant:create');
      // Not every flag that is off: only those a client shows something of.
      expect(me.featuresOff).toEqual(['similar-users']);
    });

    it.each([
      ['missing', {}],
      ['invalid', bearer('garbage')],
    ])('answers a %s token with UNAUTHENTICATED', async (_n, headers) => {
      const context = await rpcTestContext(authz, headers);
      await expect(
        controller.getCurrentUser({} as never, context),
      ).rejects.toMatchObject({ code: Code.Unauthenticated });
    });
  });
});
