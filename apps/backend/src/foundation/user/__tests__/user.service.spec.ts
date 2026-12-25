import { Test, TestingModule } from '@nestjs/testing';
import { CredentialsService } from '../../identity/services/credentials.service';
import { testCredentials } from '../../identity/__tests__/test-credentials';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UserErasureService } from '../services/user-erasure.service';
import { UserService } from '../services/user.service';
import { AppError } from '../../../kernel/errors';
import { UserRepository } from '../repositories/user.repository';
import { toTenantId } from '../../../kernel/keyspace';
import { CACHE } from '../../../infrastructure/cache/cache.port';
import { UserRole, UserStatus } from '../schemas/user.schema';
import { IUserResponse } from '../interfaces/user.interface';
import { TenantContext } from '../../../kernel/tenant/tenant.context';
import { SignupPolicyService } from '../services/signup-policy.service';

type MethodMocks<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? jest.Mock<R, A>
    : T[K];
};

const USER_ID = '64b7f0c2a1b2c3d4e5f60718';

const mockUser = (overrides = {}): IUserResponse => ({
  id: USER_ID,
  name: 'Alice',
  email: 'alice@example.com',
  status: UserStatus.ACTIVE,
  roles: [UserRole.VIEWER],
  loginCount: 0,
  ...overrides,
});

import { CREDENTIAL_ATTEMPTS } from '../../../kernel/auth/credential-attempts.port';

describe('UserService', () => {
  let service: UserService;
  let attempts: { attempt: jest.Mock };
  let commandBus: MethodMocks<CommandBus>;
  let queryBus: MethodMocks<QueryBus>;
  let repo: MethodMocks<UserRepository>;
  let eventEmitter: { emit: jest.Mock };
  let credentials: ReturnType<typeof testCredentials>;
  let cache: { del: jest.Mock; getOrLoad: jest.Mock };
  let signupPolicy: { assertAllowed: jest.Mock };
  const TENANT = toTenantId('acme');

  beforeEach(async () => {
    commandBus = { execute: jest.fn() } as unknown as MethodMocks<CommandBus>;
    queryBus = { execute: jest.fn() } as unknown as MethodMocks<QueryBus>;

    repo = {
      findById: jest.fn(),
      findByEmail: jest.fn(),
      findAccess: jest.fn(),
      findRolesPage: jest.fn(),
      findByIds: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    } as unknown as MethodMocks<UserRepository>;

    credentials = testCredentials();
    cache = {
      del: jest.fn().mockResolvedValue(undefined),
      getOrLoad: jest.fn((_k: unknown, _t: number, load: () => unknown) =>
        load(),
      ),
    };
    signupPolicy = { assertAllowed: jest.fn().mockResolvedValue(undefined) };
    attempts = {
      attempt: jest.fn(
        (_t: string, _e: string, _ip: string, check: () => Promise<boolean>) =>
          check(),
      ),
    };
    eventEmitter = { emit: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: CommandBus, useValue: commandBus },
        { provide: QueryBus, useValue: queryBus },
        { provide: UserRepository, useValue: repo },
        { provide: EventEmitter2, useValue: eventEmitter },
        { provide: CACHE, useValue: cache },
        { provide: SignupPolicyService, useValue: signupPolicy },
        { provide: CredentialsService, useValue: credentials.service },
        { provide: UserErasureService, useValue: { erase: jest.fn() } },
        { provide: CREDENTIAL_ATTEMPTS, useValue: attempts },
        // UserService reads the ambient tenant for every repository call.
        {
          provide: TenantContext,
          useValue: {
            tenantId: TENANT,
            tenant: TENANT,
            run: (_t: string, fn: () => unknown) => fn(),
          },
        },
      ],
    }).compile();

    service = module.get(UserService);
  });

  // ── create ─────────────────────────────────────────────────────────

  // Idempotency keys are kept apart per requester, so the name must arrive.
  it("creates in the requester's name", async () => {
    commandBus.execute.mockResolvedValue(mockUser());

    await service.create(
      { name: 'Alice', email: 'alice@example.com', password: 'secret' },
      'user:admin-1',
    );

    expect(commandBus.execute).toHaveBeenCalledWith(
      expect.objectContaining({ requester: 'user:admin-1' }),
    );
  });

  // ── signUp ─────────────────────────────────────────────────────────
  describe('signUp', () => {
    const dto = { name: 'A', email: 'a@example.com', password: 'password1' };

    it('admits the sign-up through the policy, then creates the user', async () => {
      commandBus.execute.mockResolvedValue(mockUser());
      await service.signUp(dto, '203.0.113.9');
      expect(signupPolicy.assertAllowed).toHaveBeenCalledWith(
        TENANT,
        '203.0.113.9',
      );
      expect(commandBus.execute).toHaveBeenCalledTimes(1);
    });

    it('creates nothing when the policy refuses', async () => {
      signupPolicy.assertAllowed.mockRejectedValue(
        new AppError('TENANT_SIGNUP_CLOSED'),
      );
      await expect(service.signUp(dto, 'ip')).rejects.toMatchObject({
        code: 'TENANT_SIGNUP_CLOSED',
      });
      expect(commandBus.execute).not.toHaveBeenCalled();
    });
  });

  // ── malformed input ────────────────────────────────────────────────
  // Reproduces the gap: a malformed id reached Mongoose, whose CastError
  // surfaced as INTERNAL, and a negative page became a negative skip.
  describe('malformed input', () => {
    it.each([
      ['findById', (s: UserService) => s.findById('not-an-id')],
      ['update', (s: UserService) => s.update('not-an-id', { name: 'x' })],
      ['delete', (s: UserService) => s.delete('not-an-id')],
      [
        'updateRoles',
        (s: UserService) => s.updateRoles('not-an-id', [UserRole.ADMIN]),
      ],
    ])('%s answers USER_NOT_FOUND for a malformed id', async (_n, call) => {
      await expect(call(service)).rejects.toMatchObject({
        code: 'USER_NOT_FOUND',
      });
      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(queryBus.execute).not.toHaveBeenCalled();
    });
  });

  // ── findMember ─────────────────────────────────────────────────────
  describe('findMember', () => {
    // Reproduces the race: the verifier read roles through the profile
    // cache, and a refill that started before a demotion wrote the old
    // roles back after the change deleted them, for the cache TTL.
    it('returns live access fields from the store, never the profile cache', async () => {
      const access = {
        status: UserStatus.ACTIVE,
        roles: [UserRole.MEMBER],
        tokenVersion: 2,
      };
      repo.findAccess.mockResolvedValue(access as never);

      await expect(service.findMember(TENANT, USER_ID)).resolves.toEqual(
        access,
      );
      expect(cache.getOrLoad).not.toHaveBeenCalled();
      expect(repo.findAccess).toHaveBeenCalledWith(TENANT, USER_ID);
    });

    it('returns null for a malformed id without a query', async () => {
      await expect(service.findMember(TENANT, 'nope')).resolves.toBeNull();
      expect(repo.findAccess).not.toHaveBeenCalled();
    });
  });

  // ── findById ───────────────────────────────────────────────────────

  it('rejects a page position whose key is not a user id', async () => {
    await expect(
      service.findPage(20, { after: 'not-an-id', served: 0 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(queryBus.execute).not.toHaveBeenCalled();
  });

  // ── update ─────────────────────────────────────────────────────────

  // ── delete ─────────────────────────────────────────────────────────

  // ── roles ──────────────────────────────────────────────────────────

  // ── current password ───────────────────────────────────────────────

  describe('self password or email change', () => {
    beforeEach(async () => {
      repo.findById.mockResolvedValue({
        _id: USER_ID,
        email: 'alice@example.com',
      } as never);
      credentials.accounts.set(
        USER_ID,
        await credentials.service.prepare('old-password-1'),
      );
    });

    // Reproduces the gap: a stolen session could change the account's
    // password or email without knowing the current password.
    it.each([
      ['password', { password: 'new-password-1' }],
      ['email', { email: 'mallory@example.com' }],
    ])(
      'requires the current password to change the %s',
      async (_label, dto) => {
        await expect(
          service.update(USER_ID, dto, { userId: USER_ID }),
        ).rejects.toMatchObject({ code: 'AUTH_CURRENT_PASSWORD_REQUIRED' });
        await expect(
          service.update(USER_ID, dto, {
            userId: USER_ID,
            currentPassword: 'wrong-password',
          }),
        ).rejects.toMatchObject({ code: 'AUTH_CURRENT_PASSWORD_REQUIRED' });
        expect(commandBus.execute).not.toHaveBeenCalled();
      },
    );

    it('counts a wrong current password toward the login lockout', async () => {
      await expect(
        service.update(
          USER_ID,
          { password: 'new-password-1' },
          {
            userId: USER_ID,
            currentPassword: 'wrong-password',
            ip: '10.0.0.9',
          },
        ),
      ).rejects.toMatchObject({ code: 'AUTH_CURRENT_PASSWORD_REQUIRED' });
      expect(attempts.attempt).toHaveBeenCalledWith(
        TENANT,
        expect.any(String),
        '10.0.0.9',
        expect.any(Function),
      );
      await expect(attempts.attempt.mock.results[0].value).resolves.toBe(false);
    });

    it('refuses the check while the account is locked out', async () => {
      attempts.attempt.mockRejectedValue(new AppError('AUTH_LOGIN_LOCKED'));
      await expect(
        service.update(
          USER_ID,
          { password: 'new-password-1' },
          { userId: USER_ID, currentPassword: 'old-password-1' },
        ),
      ).rejects.toMatchObject({ code: 'AUTH_LOGIN_LOCKED' });
      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it.each([
      [
        'with the correct current password',
        { password: 'new-password-1' },
        { userId: USER_ID, currentPassword: 'old-password-1' },
      ],
      ['of the profile only', { name: 'Al' }, { userId: USER_ID }],
      [
        'by an admin of another user',
        { password: 'new-password-1' },
        { userId: 'admin-1' },
      ],
    ])('accepts a change %s', async (_label, dto, by) => {
      commandBus.execute.mockResolvedValue(mockUser());
      await service.update(USER_ID, dto, by);
      expect(commandBus.execute).toHaveBeenCalled();
    });

    it('does not ask an account that signs in through a provider', async () => {
      credentials.accounts.set(USER_ID, {
        provider: 'github',
        providerId: 'gh-1',
      });
      commandBus.execute.mockResolvedValue(mockUser());
      await service.update(
        USER_ID,
        { password: 'new-password-1' },
        { userId: USER_ID },
      );
      expect(commandBus.execute).toHaveBeenCalled();
    });
  });

  // ── lookups for other units ───────────────────────────────────────

  describe('findManyByIds', () => {
    // The directory hydrates similarity hits with it: one query for all.
    it('loads the live users among the ids in one query, skipping ids that cannot exist', async () => {
      const other = '64b7f0c2a1b2c3d4e5f60719';
      repo.findByIds.mockResolvedValue([
        { _id: USER_ID, name: 'A', email: 'a@x', status: 'active', roles: [] },
      ] as unknown as Awaited<ReturnType<UserRepository['findByIds']>>);

      const users = await service.findManyByIds(TENANT, [
        USER_ID,
        'not-an-id',
        other,
      ]);

      expect(repo.findByIds).toHaveBeenCalledTimes(1);
      expect(repo.findByIds).toHaveBeenCalledWith(TENANT, [USER_ID, other]);
      expect(users.map((u) => u.id)).toEqual([USER_ID]);
      await expect(service.findManyByIds(TENANT, ['x'])).resolves.toEqual([]);
      expect(repo.findByIds).toHaveBeenCalledTimes(1);
    });
  });

  describe('findRecipient', () => {
    it("reads the user's current address and status, null once deleted", async () => {
      repo.findById.mockResolvedValueOnce({
        name: 'Ada',
        email: 'ada@x',
        status: UserStatus.INACTIVE,
      } as never);

      await expect(service.findRecipient(TENANT, USER_ID)).resolves.toEqual({
        name: 'Ada',
        email: 'ada@x',
        status: UserStatus.INACTIVE,
      });
      expect(repo.findById).toHaveBeenCalledWith(TENANT, USER_ID);

      repo.findById.mockResolvedValue(null);
      await expect(service.findRecipient(TENANT, USER_ID)).resolves.toBeNull();
      await expect(service.findRecipient(TENANT, 'x')).resolves.toBeNull();
    });
  });
});
