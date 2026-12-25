/**
 * Auth integration test — real Redis (redis:7-alpine, behind the kv and
 * ratelimit redis adapters) + real MongoDB (mongo:7, single-node replica set
 * via @testcontainers/mongodb).
 *
 * Exercises the real AuthService + UserRepository end to end:
 *   register/create user → login → verify token pair → refresh (rotation) →
 *   old refresh token rejected → logout → blacklisted access token +
 *   refresh token revoked.
 *
 * The full UserService drags in ClickHouse/Elasticsearch/Vault/CQRS, so the
 * suite provides a thin UserService adapter that delegates the three methods
 * AuthService actually uses to the *real* UserRepository against real Mongo.
 */
import { USER_MODELS, USER_STORE } from '../support/user-store';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import * as bcrypt from 'bcrypt';
import {
  TOKEN_KEYS,
  TOKEN_SIGNER,
  type TokenKeysPort,
} from '../../src/infrastructure/crypto/token.port';
import { KEYED_HMAC } from '../../src/infrastructure/crypto/keyed-hmac.port';
import {
  testKeyedHmac,
  testTokenKeys,
  testTokenSigner,
} from '../../src/foundation/auth/__tests__/token-fixtures';
import { CryptoModule } from '../../src/infrastructure/crypto/crypto.module';
import Redis from 'ioredis';
import {
  MongoDBContainer,
  StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import { RedisContainer, StartedRedisContainer } from '@testcontainers/redis';
import { AuditLogService } from '../../src/common/audit/audit-log.service';
import { AuthService } from '../../src/foundation/auth/services/auth.service';
import { LoginLockoutService } from '../../src/foundation/auth/services/login-lockout.service';
import { TokenVerifierService } from '../../src/foundation/auth/services/token-verifier.service';
import { TENANT_DIRECTORY } from '../../src/kernel/tenant/tenant-directory.port';
import { UserStatus } from '../../src/foundation/user/constants/user.enums';
import {
  REFRESH_TOKEN_KEY,
  TOKEN_REVOKED_KEY,
} from '../../src/foundation/auth/constants/auth.constants';
import { toTenantId } from '../../src/kernel/keyspace';
import { KV } from '../../src/infrastructure/kv/kv.port';
import { RedisKvAdapter } from '../../src/infrastructure/kv/adapters/redis/redis-kv.adapter';
import { RATE_LIMIT } from '../../src/infrastructure/ratelimit/ratelimit.port';
import { RedisRateLimitAdapter } from '../../src/infrastructure/ratelimit/adapters/redis/redis-ratelimit.adapter';
import {
  MEMBER_DIRECTORY,
  type MemberDirectory,
} from '../../src/kernel/auth/member-directory.port';
import { CredentialsRepository } from '../../src/foundation/identity/repositories/credentials.repository';
import { CredentialsService } from '../../src/foundation/identity/services/credentials.service';
import {
  Credentials,
  CredentialsSchema,
} from '../../src/foundation/identity/schemas/credentials.schema';
import { UserRepository } from '../../src/foundation/user/repositories/user.repository';
import { UserTransformer } from '../../src/foundation/user/transformers/user.transformer';
import { type UserDocument } from '../../src/foundation/user/schemas/user.schema';
import { describeWithDocker } from '../support/docker';

const ACME = toTenantId('acme');
const GLOBEX = toTenantId('globex');

/** Glob over every refresh-token key of one user in tenant acme. */
const refreshTokenPattern = (userId: string) =>
  REFRESH_TOKEN_KEY.forTenant(ACME, userId, 'x').replace(/x$/, '*');

jest.setTimeout(240_000);

describeWithDocker('AuthService (integration)')(
  'AuthService (integration)',
  () => {
    let mongo: StartedMongoDBContainer;
    let redisContainer: StartedRedisContainer;
    let redis: Redis;
    let moduleRef: TestingModule;
    let authService: AuthService;
    let userRepo: UserRepository;
    let credentials: CredentialsRepository;
    let tokenKeys: TokenKeysPort;
    let verifier: TokenVerifierService;

    const email = 'alice@example.com';
    const password = 'S3cret-password!';

    /** An account and its credentials, as CreateUserCommand writes them. */
    const register = async (fields: {
      name: string;
      email: string;
      passwordHash: string;
    }) => {
      const { passwordHash, ...profile } = fields;
      const user = await userRepo.create(ACME, profile);
      await credentials.create(ACME, user._id.toString(), { passwordHash });
      return user;
    };

    beforeAll(async () => {
      [mongo, redisContainer] = await Promise.all([
        new MongoDBContainer('mongo:7').start(),
        new RedisContainer('redis:7-alpine').start(),
      ]);

      redis = new Redis({
        host: redisContainer.getHost(),
        port: redisContainer.getPort(),
        maxRetriesPerRequest: 3,
      });

      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(mongo.getConnectionString(), {
            directConnection: true,
          }),
          MongooseModule.forFeature([
            ...USER_MODELS,
            { name: Credentials.name, schema: CredentialsSchema },
          ]),
          CryptoModule.forRoot(),
        ],
        providers: [
          AuthService,
          TokenVerifierService,
          LoginLockoutService,
          ...USER_STORE,
          {
            provide: ConfigService,
            useValue: { getOrThrow: () => '15m', get: () => undefined },
          },
          { provide: AuditLogService, useValue: { record: jest.fn() } },
          { provide: TOKEN_SIGNER, useFactory: testTokenSigner },
          { provide: TOKEN_KEYS, useFactory: testTokenKeys },
          { provide: KEYED_HMAC, useFactory: testKeyedHmac },
          {
            provide: TENANT_DIRECTORY,
            useValue: {
              find: (id: string) =>
                Promise.resolve({
                  id,
                  name: id,
                  status: 'active',
                  selfSignup: true,
                }),
            },
          },
          { provide: KV, useFactory: () => new RedisKvAdapter(redis) },
          {
            provide: RATE_LIMIT,
            useFactory: () => new RedisRateLimitAdapter(redis),
          },
          CredentialsRepository,
          CredentialsService,
          {
            // Thin adapter over the real repository: what auth asks of a member.
            provide: MEMBER_DIRECTORY,
            inject: [UserRepository],
            useFactory: (repo: UserRepository): Partial<MemberDirectory> => {
              const account = (user: UserDocument | null) =>
                user ? UserTransformer.toAccount(user) : null;
              return {
                findAccountByEmail: async (t, e) =>
                  account(await repo.findByEmail(t, e)),
                findAccountById: async (t, id) =>
                  account(await repo.findById(t, id)),
                findMember: (t, id) => repo.findAccess(t, id),
                recordLogin: (t, id) => repo.incrementLoginCount(t, id),
              };
            },
          },
        ],
      }).compile();

      await moduleRef.init();

      authService = moduleRef.get(AuthService);
      userRepo = moduleRef.get(UserRepository);
      credentials = moduleRef.get(CredentialsRepository);
      tokenKeys = moduleRef.get(TOKEN_KEYS);
      verifier = moduleRef.get(TokenVerifierService);

      // "register" — create the user with a real bcrypt hash
      await register({
        name: 'Alice',
        email,
        passwordHash: await bcrypt.hash(password, 10),
      });
    });

    afterAll(async () => {
      await moduleRef?.close();
      redis?.disconnect();
      await Promise.all([mongo?.stop(), redisContainer?.stop()]);
    });

    it('replaces a bcrypt hash with argon2id at login, once, ending no session', async () => {
      const legacy = 'legacy@example.com';
      const user = await register({
        name: 'Legacy',
        email: legacy,
        passwordHash: await bcrypt.hash(password, 4),
      });
      const stored = async () =>
        (await credentials.findPasswordHash(ACME, user._id.toString()))!;

      const { refreshToken } = await authService.login(ACME, {
        email: legacy,
        password,
      });
      const upgraded = await stored();
      expect(upgraded).toMatch(/^\$argon2id\$/);
      expect((await userRepo.findByEmail(ACME, legacy))!.tokenVersion).toBe(
        user.tokenVersion,
      );
      await expect(authService.refresh(refreshToken)).resolves.toBeDefined();

      await authService.login(ACME, { email: legacy, password });
      expect(await stored()).toBe(upgraded);
    });

    it('runs the full auth lifecycle against real Redis and Mongo', async () => {
      // ── login → token pair ──────────────────────────────────────────
      const pair = await authService.login(ACME, { email, password });
      expect(pair.accessToken).toBeTruthy();
      expect(pair.refreshToken).toBeTruthy();

      const payload = (await tokenKeys.verify(pair.accessToken)) as {
        sub: string;
        email: string;
        jti: string;
        exp: number;
        tenantId: string;
      };
      expect(payload.email).toBe(email);
      expect(payload.jti).toBeTruthy();
      expect(payload.tenantId).toBe('acme');

      // refresh token is stored under the tenant-scoped refresh-token key
      const rtKeys = await redis.keys(refreshTokenPattern(payload.sub));
      expect(rtKeys.length).toBe(1);

      // login recorded (fire-and-forget — poll briefly)
      await new Promise((r) => setTimeout(r, 200));
      const user = await userRepo.findByEmail(ACME, email);
      expect(user!.loginCount).toBe(1);

      // ── refresh → rotation ──────────────────────────────────────────
      const rotated = await authService.refresh(pair.refreshToken);
      expect(rotated.accessToken).not.toBe(pair.accessToken);
      expect(rotated.refreshToken).not.toBe(pair.refreshToken);

      // the old one is spent: presented much later it fails, and ends the
      // session of whoever holds what was made from it
      const copied = await authService.login(ACME, { email, password });
      const made = await authService.refresh(copied.refreshToken);
      const later = Date.now() + 10 * 60_000;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
      await expect(
        authService.refresh(copied.refreshToken),
      ).rejects.toMatchObject({ status: 401 });
      clock.mockRestore();
      await expect(
        authService.refresh(made.refreshToken),
      ).rejects.toMatchObject({ status: 401 });

      // ── logout → access token blacklisted + refresh token revoked ──
      const rotatedPayload = (await tokenKeys.verify(rotated.accessToken)) as {
        jti: string;
        exp: number;
        sub: string;
      };
      expect(await authService.isBlacklisted(rotatedPayload.jti)).toBe(false);

      await authService.logout(rotated.accessToken, rotated.refreshToken);

      expect(await authService.isBlacklisted(rotatedPayload.jti)).toBe(true);
      expect(
        await redis.exists(TOKEN_REVOKED_KEY.global(rotatedPayload.jti)),
      ).toBe(1);

      // refresh token gone from the store; using it fails
      expect(
        (await redis.keys(refreshTokenPattern(rotatedPayload.sub))).length,
      ).toBe(0);
      await expect(
        authService.refresh(rotated.refreshToken),
      ).rejects.toMatchObject({ status: 401 });
      await expect(verifier.verify(rotated.accessToken)).rejects.toMatchObject({
        code: 'AUTH_TOKEN_REVOKED',
      });
    });

    it('rejects a wrong password and unknown users', async () => {
      await expect(
        authService.login(ACME, { email, password: 'wrong-password' }),
      ).rejects.toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS' });
      await expect(
        authService.login(ACME, { email: 'nobody@example.com', password }),
      ).rejects.toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS' });
    });

    it("never signs in to another tenant's account", async () => {
      await expect(
        authService.login(GLOBEX, { email, password }),
      ).rejects.toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS' });
    });

    it('ends access and refresh for a suspended account', async () => {
      const bob = await register({
        name: 'Bob',
        email: 'bob@example.com',
        passwordHash: await bcrypt.hash(password, 4),
      });
      const pair = await authService.login(ACME, {
        email: 'bob@example.com',
        password,
      });
      await expect(verifier.verify(pair.accessToken)).resolves.toMatchObject({
        userId: bob._id.toString(),
        tenantId: 'acme',
      });

      await userRepo.update(ACME, bob._id.toString(), {
        status: UserStatus.INACTIVE,
      });

      await expect(verifier.verify(pair.accessToken)).rejects.toMatchObject({
        code: 'AUTH_ACCOUNT_INACTIVE',
      });
      await expect(
        authService.refresh(pair.refreshToken),
      ).rejects.toMatchObject({ code: 'AUTH_ACCOUNT_INACTIVE' });
    });
  },
);
