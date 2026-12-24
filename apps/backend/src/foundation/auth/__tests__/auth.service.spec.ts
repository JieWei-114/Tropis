import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import {
  MEMBER_DIRECTORY,
  type MemberAccount,
  type MemberDirectory,
} from '../../../kernel/auth/member-directory.port';
import { CredentialsService } from '../../identity/services/credentials.service';
import { testCredentials } from '../../identity/__tests__/test-credentials';
import {
  TOKEN_SIGNER,
  type AccessTokenClaims,
} from '../../../infrastructure/crypto/token.port';
import { KEYED_HMAC } from '../../../infrastructure/crypto/keyed-hmac.port';
import { createHash } from 'crypto';
import { captureLogs } from '../../../kernel/observability/__tests__/harness';
import { AppError } from '../../../kernel/errors';
import { toTenantId } from '../../../kernel/keyspace';
import { InMemoryKvAdapter } from '../../../infrastructure/kv/__tests__/in-memory-kv.adapter';
import { KV } from '../../../infrastructure/kv/kv.port';
import { AuthService } from '../services/auth.service';
import { UserStatus } from '../../user/constants/user.enums';
import { LoginLockoutService } from '../services/login-lockout.service';
import {
  REFRESH_TOKEN_KEY,
  TOKEN_REVOKED_KEY,
} from '../constants/auth.constants';
import { TENANT_DIRECTORY } from '../../../kernel/tenant/tenant-directory.port';
import { activeTenant, testKeyedHmac } from './token-fixtures';

/** A member and, so a test states both in one place, its password hash. */
const asUserWithPassword = (
  fields: Partial<MemberAccount> & { passwordHash?: string },
): MemberAccount => ({ tokenVersion: 0, ...fields }) as MemberAccount;

const TENANT = toTenantId('initech');
const OTHER_TENANT = toTenantId('acme');

const refreshKeyFor = (tenant: string, userId: string, tokenId: string) =>
  REFRESH_TOKEN_KEY.forTenant(
    toTenantId(tenant),
    userId,
    createHash('sha256').update(tokenId).digest('hex'),
  );

describe('AuthService', () => {
  let service: AuthService;
  let userService: jest.Mocked<
    Pick<
      MemberDirectory,
      'findAccountByEmail' | 'recordLogin' | 'findAccountById'
    >
  >;
  let jwtService: {
    sign: jest.Mock<Promise<string>, [AccessTokenClaims, number]>;
  };
  const hmac = testKeyedHmac();
  let kv: InMemoryKvAdapter;
  let lockout: {
    assertNotLocked: jest.Mock;
    recordFailure: jest.Mock;
    reset: jest.Mock;
  };
  let tenants: { find: jest.Mock };
  let credentials: ReturnType<typeof testCredentials>;

  const mockUserWithPassword = {
    id: 'user-123',
    email: 'alice@example.com',
    passwordHash: '', // set per test via bcrypt.hash
    status: UserStatus.ACTIVE,
    tenantId: 'initech',
  };

  // Mirror AuthService: HMAC-sign the token so decodeRefreshToken accepts it.
  const encodeRefreshToken = async (
    userId: string,
    tokenId: string,
    tenantId = 'initech',
  ) => {
    const sig = await hmac.tag(
      'refresh-token',
      `${tenantId}\n${userId}\n${tokenId}`,
    );
    return Buffer.from(
      JSON.stringify({ tenantId, userId, tokenId, sig }),
    ).toString('base64url');
  };

  /** Stores a live refresh token, as createRefreshToken would. */
  const storeRefreshToken = (
    userId: string,
    tokenId: string,
    tenant = 'initech',
  ) => kv.set(refreshKeyFor(tenant, userId, tokenId), true, { ttlSeconds: 60 });

  beforeEach(async () => {
    userService = {
      findAccountByEmail: jest.fn(),
      recordLogin: jest.fn().mockResolvedValue(undefined),
      findAccountById: jest.fn(),
    };

    jwtService = {
      sign: jest.fn().mockResolvedValue('signed.jwt.token'),
    };

    kv = new InMemoryKvAdapter();

    lockout = {
      assertNotLocked: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
      reset: jest.fn().mockResolvedValue(undefined),
    };

    tenants = { find: jest.fn().mockResolvedValue(activeTenant()) };
    credentials = testCredentials();
    credentials.repository.findPasswordHash.mockImplementation(async () => {
      const found = (await userService.findAccountByEmail.mock.results.at(-1)
        ?.value) as { passwordHash?: string } | null | undefined;
      return found?.passwordHash ?? null;
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: MEMBER_DIRECTORY, useValue: userService },
        { provide: TOKEN_SIGNER, useValue: jwtService },
        { provide: KEYED_HMAC, useValue: hmac },
        { provide: ConfigService, useValue: { getOrThrow: () => '15m' } },
        { provide: KV, useValue: kv },
        { provide: LoginLockoutService, useValue: lockout },
        { provide: TENANT_DIRECTORY, useValue: tenants },
        { provide: CredentialsService, useValue: credentials.service },
      ],
    }).compile();

    service = module.get(AuthService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('login', () => {
    // Reproduces the tenant enumeration: an anonymous login answered
    // TENANT_NOT_FOUND or TENANT_INACTIVE, telling a caller which tenant ids
    // exist and which are suspended.
    it.each([
      ['not registered', null],
      ['suspended', activeTenant({ status: 'suspended' })],
    ])(
      'answers AUTH_INVALID_CREDENTIALS when the tenant is %s',
      async (_label, record) => {
        tenants.find.mockResolvedValue(record);
        await expect(
          service.login(TENANT, {
            email: 'alice@example.com',
            password: 'secret123',
          }),
        ).rejects.toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS' });
        expect(userService.findAccountByEmail).not.toHaveBeenCalled();
      },
    );

    // Reproduces the timing oracle: no password work was done for an unknown
    // email or tenant, so a fast 401 meant "no such account".
    it.each([
      ['email', () => userService.findAccountByEmail.mockResolvedValue(null)],
      ['tenant', () => tenants.find.mockResolvedValue(null)],
    ])(
      'does the password work for an unknown %s too',
      async (_what, arrange) => {
        arrange();
        await expect(
          service.login(TENANT, { email: 'x@example.com', password: 'pw' }),
        ).rejects.toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS' });
        expect(credentials.passwords.verify).toHaveBeenCalledWith('pw', null);
      },
    );

    it('issues a token pair and starts the lockout counter over', async () => {
      userService.findAccountByEmail.mockResolvedValue(
        asUserWithPassword({
          ...mockUserWithPassword,
          passwordHash: await bcrypt.hash('secret123', 4),
          tokenVersion: 4,
        }),
      );

      const result = await service.login(
        TENANT,
        { email: 'alice@example.com', password: 'secret123' },
        '10.0.0.1',
      );

      expect(result.accessToken).toBe('signed.jwt.token');
      const [claims, ttlSeconds] = jwtService.sign.mock.calls[0];
      expect(claims).toMatchObject({
        sub: 'user-123',
        email: 'alice@example.com',
        tenantId: 'initech',
        jti: expect.any(String) as unknown,
        tv: 4,
      });
      // Read fresh from the member record on every call instead.
      expect(claims).not.toHaveProperty('roles');
      expect(ttlSeconds).toBe(900);
      // refresh token persisted in kv, tenant-scoped
      const { tenantId, userId, tokenId } = JSON.parse(
        Buffer.from(result.refreshToken, 'base64url').toString('utf8'),
      ) as { tenantId: string; userId: string; tokenId: string };
      expect({ tenantId, userId }).toEqual({
        tenantId: 'initech',
        userId: 'user-123',
      });
      await expect(
        kv.exists(refreshKeyFor(tenantId, userId, tokenId)),
      ).resolves.toBe(true);
      expect(lockout.reset).toHaveBeenCalledWith(
        TENANT,
        'alice@example.com',
        '10.0.0.1',
      );
    });

    it('logs in even when recording the login fails, and logs why', async () => {
      const { records } = captureLogs();
      userService.recordLogin.mockRejectedValue(new Error('mongo down'));
      userService.findAccountByEmail.mockResolvedValue(
        asUserWithPassword({
          ...mockUserWithPassword,
          passwordHash: await bcrypt.hash('correct-password', 4),
        }),
      );
      await expect(
        service.login(TENANT, {
          email: 'alice@example.com',
          password: 'correct-password',
        }),
      ).resolves.toHaveProperty('accessToken');
      expect(records).toContainEqual(
        expect.objectContaining({
          event: 'auth.record-login-failed',
          'user.id': 'user-123',
        }),
      );
    });

    it('checks lockout before password verification and rejects when locked', async () => {
      lockout.assertNotLocked.mockRejectedValue(new Error('locked'));

      await expect(
        service.login(
          TENANT,
          { email: 'alice@example.com', password: 'secret123' },
          '1.2.3.4',
        ),
      ).rejects.toThrow('locked');
      expect(userService.findAccountByEmail).not.toHaveBeenCalled();
    });
  });

  describe('refreshTokenOwner', () => {
    it('names the owner of a token we signed, nobody for a forged or missing one', async () => {
      const forged = Buffer.from(
        JSON.stringify({
          tenantId: 'initech',
          userId: 'user-123',
          tokenId: 'tok-1',
          sig: 'f'.repeat(64),
        }),
      ).toString('base64url');

      await expect(
        service.refreshTokenOwner(
          await encodeRefreshToken('user-123', 'tok-1'),
        ),
      ).resolves.toEqual({ tenantId: 'initech', userId: 'user-123' });
      await expect(service.refreshTokenOwner(forged)).resolves.toBeNull();
      await expect(service.refreshTokenOwner('garbage')).resolves.toBeNull();
      await expect(service.refreshTokenOwner(undefined)).resolves.toBeNull();
    });
  });

  describe('logout / isBlacklisted', () => {
    it('revokes the access token until it expires, and the refresh token', async () => {
      const exp = Math.floor(Date.now() / 1000) + 60;
      await storeRefreshToken('user-123', 'tok-1');
      const set = jest.spyOn(kv, 'set');

      await service.logout(
        'jti-1',
        exp,
        await encodeRefreshToken('user-123', 'tok-1'),
      );

      expect(set).toHaveBeenCalledWith(
        TOKEN_REVOKED_KEY.global('jti-1'),
        true,
        { ttlSeconds: expect.any(Number) as number },
      );
      const ttl = (set.mock.calls[0][2] as { ttlSeconds: number }).ttlSeconds;
      expect(ttl).toBeGreaterThanOrEqual(59);
      expect(ttl).toBeLessThanOrEqual(60);
      await expect(service.isBlacklisted('jti-1')).resolves.toBe(true);
      // key stores a hash of the tokenId, not the raw id
      await expect(
        kv.exists(refreshKeyFor('initech', 'user-123', 'tok-1')),
      ).resolves.toBe(false);
      expect(refreshKeyFor('initech', 'user-123', 'tok-1')).toMatch(
        /:user-123:[0-9a-f]{64}$/,
      );
    });

    it('does not blacklist an already-expired token', async () => {
      const exp = Math.floor(Date.now() / 1000) - 60;
      const set = jest.spyOn(kv, 'set');

      await service.logout('jti-1', exp);

      expect(set).not.toHaveBeenCalled();
      await expect(service.isBlacklisted('jti-1')).resolves.toBe(false);
    });
  });

  describe('refresh', () => {
    it('rejects a forged or malformed refresh token before any store lookup', async () => {
      await storeRefreshToken('victim', 'guess'); // the store would say "valid" if reached
      const del = jest.spyOn(kv, 'del');
      // Attacker fabricates {tenantId, userId, tokenId} with a bogus signature.
      const forged = Buffer.from(
        JSON.stringify({
          tenantId: 'initech',
          userId: 'victim',
          tokenId: 'guess',
          sig: 'deadbeef',
        }),
      ).toString('base64url');

      await expect(service.refresh(forged)).rejects.toMatchObject({
        status: 401,
      });
      await expect(service.refresh('not-base64-json')).rejects.toMatchObject({
        status: 401,
      });
      expect(del).not.toHaveBeenCalled(); // rejected on signature, pre-lookup
    });

    it('rejects a refresh token re-signed for another tenant', async () => {
      await storeRefreshToken('user-123', 'tok-1', 'initech');
      // Same user and token id, tenant swapped: the HMAC covers the tenant.
      const swapped = JSON.parse(
        Buffer.from(
          await encodeRefreshToken('user-123', 'tok-1'),
          'base64url',
        ).toString('utf8'),
      ) as Record<string, string>;
      const tampered = Buffer.from(
        JSON.stringify({ ...swapped, tenantId: OTHER_TENANT }),
      ).toString('base64url');

      await expect(service.refresh(tampered)).rejects.toMatchObject({
        status: 401,
      });
    });

    it('rotates the token and issues a new pair', async () => {
      await storeRefreshToken('user-123', 'tok-1');
      userService.findAccountById.mockResolvedValue(
        asUserWithPassword({
          id: 'user-123',
          email: 'alice@example.com',
          passwordHash: 'x',
          status: UserStatus.ACTIVE,
          tenantId: 'initech',
        }),
      );

      const result = await service.refresh(
        await encodeRefreshToken('user-123', 'tok-1'),
      );

      await expect(
        kv.exists(refreshKeyFor('initech', 'user-123', 'tok-1')),
      ).resolves.toBe(false);
      expect(userService.findAccountById).toHaveBeenCalledWith(
        TENANT,
        'user-123',
      );
      expect(result.accessToken).toBe('signed.jwt.token');
      expect(typeof result.refreshToken).toBe('string');
    });

    it('lets only one of two concurrent refreshes of the same token succeed', async () => {
      await storeRefreshToken('user-123', 'tok-1');
      userService.findAccountById.mockResolvedValue(
        asUserWithPassword({
          id: 'user-123',
          email: 'alice@example.com',
          passwordHash: 'x',
          status: UserStatus.ACTIVE,
          tenantId: 'initech',
        }),
      );
      const token = await encodeRefreshToken('user-123', 'tok-1');

      const results = await Promise.allSettled([
        service.refresh(token),
        service.refresh(token),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });

    // Reproduces the gap: the old token was spent first, so a store or keys
    // service that failed a moment later signed the user out.
    it('keeps the session when the new pair cannot be made', async () => {
      await storeRefreshToken('user-123', 'tok-1');
      userService.findAccountById.mockResolvedValue(
        asUserWithPassword(mockUserWithPassword),
      );
      jwtService.sign.mockRejectedValueOnce(new Error('keys service down'));
      const token = await encodeRefreshToken('user-123', 'tok-1');

      await expect(service.refresh(token)).rejects.toThrow('keys service down');
      await expect(service.refresh(token)).resolves.toMatchObject({
        accessToken: 'signed.jwt.token',
      });
    });

    // Reproduces the gap: an outage of the keys service read as a forged
    // token, and a 401 makes the client drop its session.
    it('does not call a token forged when its signature could not be checked', async () => {
      const token = await encodeRefreshToken('user-123', 'tok-1');
      const down = new AppError('SERVICE_UNAVAILABLE');
      jest.spyOn(hmac, 'verify').mockRejectedValue(down);

      await expect(service.refresh(token)).rejects.toBe(down);
      await expect(service.logout(undefined, undefined, token)).rejects.toBe(
        down,
      );
    });

    // Reproduces the suspension bypass: refresh never checked the account
    // status, so a suspended user could keep rotating refresh tokens and
    // minting access tokens.
    it.each([
      ['no longer active', UserStatus.INACTIVE, 'AUTH_ACCOUNT_INACTIVE'],
      ['gone', null, 'AUTH_TOKEN_INVALID'],
    ])(
      'refuses to refresh an account that is %s',
      async (_label, status, code) => {
        await storeRefreshToken('user-123', 'tok-1');
        userService.findAccountById.mockResolvedValue(
          status && asUserWithPassword({ ...mockUserWithPassword, status }),
        );

        await expect(
          service.refresh(await encodeRefreshToken('user-123', 'tok-1')),
        ).rejects.toMatchObject({ code });
        expect(jwtService.sign).not.toHaveBeenCalled();
      },
    );

    // Reproduces the gap: a password change left every refresh token valid,
    // so a stolen session survived the change.
    it('refuses a refresh token issued before the token version was bumped', async () => {
      const hash = await bcrypt.hash('secret123', 10);
      userService.findAccountByEmail.mockResolvedValue({
        ...mockUserWithPassword,
        passwordHash: hash,
        tokenVersion: 0,
      } as never);
      const { refreshToken } = await service.login(TENANT, {
        email: 'alice@example.com',
        password: 'secret123',
      });
      userService.findAccountById.mockResolvedValue({
        ...mockUserWithPassword,
        tokenVersion: 1,
      } as never);
      jwtService.sign.mockClear();

      await expect(service.refresh(refreshToken)).rejects.toMatchObject({
        code: 'AUTH_TOKEN_REVOKED',
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
    });
  });
});
