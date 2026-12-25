import { Test, type TestingModule } from '@nestjs/testing';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type HandlerContext } from '@connectrpc/connect';
import { AuditLogService } from '../../../common/audit/audit-log.service';
import { shippedPolicy } from '../../../infrastructure/policy/__tests__/policy-doubles';
import { POLICY } from '../../../infrastructure/policy/policy.port';
import { TOKEN_VERIFIER } from '../../../kernel/auth/token-verifier.port';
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
import { UserRpcController } from '../controllers/user.rpc.controller';
import type { IUserResponse } from '../interfaces/user.interface';
import { UserRole, UserStatus } from '../schemas/user.schema';
import { UserService } from '../services/user.service';
import {
  EmptyRequestSchema,
  FindByIdRequestSchema,
  RecordTrackingConsentRequestSchema,
  ReplaceUserRequestSchema,
  SignUpRequestSchema,
  UpdateUserRequestSchema,
} from '../../../gen/user/v1/user_pb';

const mockUser = (overrides = {}): IUserResponse => ({
  id: 'user-123',
  name: 'Alice',
  email: 'alice@example.com',
  status: UserStatus.ACTIVE,
  roles: [UserRole.EDITOR],
  loginCount: 3,
  ...overrides,
});

const validToken = signAccessToken({
  sub: 'user-123',
  email: 'alice@example.com',
  roles: [UserRole.EDITOR],
});
const adminToken = signAccessToken({
  sub: 'admin-1',
  email: 'root@example.com',
  roles: [UserRole.ADMIN],
});
const expiredToken = signAccessToken({ sub: 'user-123' }, { expiresIn: -1 });

const rpcCode = async (promise: Promise<unknown>): Promise<Code> => {
  try {
    await promise;
  } catch (err) {
    const mapped = toConnectError(err);
    expect(mapped).toBeInstanceOf(ConnectError);
    return mapped.code;
  }
  throw new Error('expected an error');
};

type Served = Pick<UserService, 'signUp' | 'findById' | 'update'>;

// Decided by the rules that ship, so these are what each role really gets.
describe('UserRpcController', () => {
  let controller: RpcCalls<UserRpcController>;
  let userService: { [K in keyof Served]: jest.MockedFunction<Served[K]> };
  let audit: { record: jest.Mock };

  const ctx = (token?: string): HandlerContext =>
    rpcContextFor(credentialsFor(token));

  beforeEach(async () => {
    userService = {
      signUp: jest.fn(),
      findById: jest.fn(),
      update: jest.fn(),
    };
    audit = { record: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserRpcController,
        RpcAuthzService,
        AuthorizationService,
        { provide: UserService, useValue: userService },
        { provide: AuditLogService, useValue: audit },
        { provide: POLICY, useValue: await shippedPolicy() },
        { provide: TOKEN_VERIFIER, useValue: {} },
      ],
    }).compile();
    controller = withAuthorization(
      module.get(UserRpcController),
      module.get(AuthorizationService),
    );
  });

  it('keeps what was answered to the tracking question, and by whom', async () => {
    const answer = create(RecordTrackingConsentRequestSchema, {
      choice: 'denied',
      notice: '2026-12',
    });

    await controller.recordTrackingConsent(answer, ctx(validToken));

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'privacy.tracking_denied',
        actorUserId: 'user-123',
        resource: 'privacy-notice/2026-12',
        outcome: 'success',
      }),
    );
    await expect(
      rpcCode(controller.recordTrackingConsent(answer, ctx())),
    ).resolves.toBe(Code.Unauthenticated);
  });

  // ── SignUp ───────────────────────────────────────────────────────────────

  describe('signUp', () => {
    const request = create(SignUpRequestSchema, {
      name: 'Alice',
      email: 'alice@example.com',
      password: 'pass1234',
    });

    it('needs no token and counts the address the proxy saw', async () => {
      userService.signUp.mockResolvedValue(mockUser());

      const res = await controller.signUp(
        request,
        rpcContextFor({}, { 'x-forwarded-for': '203.0.113.9, 10.0.0.2' }),
      );

      expect(res).toMatchObject({ id: 'user-123', loginCount: 3 });
      expect(userService.signUp).toHaveBeenCalledWith(
        {
          name: 'Alice',
          email: 'alice@example.com',
          password: 'pass1234',
          age: undefined,
          idempotencyKey: undefined,
        },
        '10.0.0.2',
      );
    });

    it('refuses a short password before anything runs', async () => {
      expect(
        await rpcCode(
          controller.signUp({ ...request, password: 'short' }, ctx()),
        ),
      ).toBe(Code.InvalidArgument);
      expect(userService.signUp).not.toHaveBeenCalled();
    });
  });

  // ── FindById ─────────────────────────────────────────────────────────────

  describe('findById', () => {
    const own = create(FindByIdRequestSchema, { id: 'user-123' });

    it('returns the own account with its timestamps and roles', async () => {
      userService.findById.mockResolvedValue(
        mockUser({ createdAt: '2026-01-02T03:04:05.000Z' }),
      );
      const res = await controller.findById(own, ctx(validToken));
      expect(res).toMatchObject({
        id: 'user-123',
        roles: ['editor'],
        createdAt: { seconds: 1767323045n },
        updatedAt: undefined,
      });
    });

    // Reproduces the gap: any signed-in user could read everyone's profile.
    it("refuses another user's account, an admin's request included", async () => {
      expect(await rpcCode(controller.findById(own, ctx()))).toBe(
        Code.Unauthenticated,
      );
      expect(await rpcCode(controller.findById(own, ctx(adminToken)))).toBe(
        Code.PermissionDenied,
      );
      expect(userService.findById).not.toHaveBeenCalled();
    });
  });

  // ── GetMe ────────────────────────────────────────────────────────────────

  describe('getMe', () => {
    it('returns the caller from the authorization header', async () => {
      userService.findById.mockResolvedValue(mockUser());

      const res = await controller.getMe(
        create(EmptyRequestSchema),
        ctx(validToken),
      );

      expect(res.id).toBe('user-123');
      expect(userService.findById).toHaveBeenCalledWith('user-123');
    });

    it.each([
      ['an expired', expiredToken],
      ['a forged', 'not-a-token'],
      ['a missing', undefined],
    ])('rejects %s token with UNAUTHENTICATED', async (_label, token) => {
      const code = await rpcCode(
        controller.getMe(create(EmptyRequestSchema), ctx(token)),
      );
      expect(code).toBe(Code.Unauthenticated);
    });
  });

  // ── Update ───────────────────────────────────────────────────────────────

  describe('update', () => {
    const req = (fields = {}) =>
      create(UpdateUserRequestSchema, { id: 'user-123', ...fields });

    it('passes only the set fields to UserService', async () => {
      userService.update.mockResolvedValue(mockUser({ name: 'Bob' }));

      const res = await controller.update(
        req({ name: 'Bob' }),
        ctx(validToken),
      );

      const dto = userService.update.mock.calls[0][1];
      expect(dto).toEqual(expect.objectContaining({ name: 'Bob' }));
      expect(dto.email).toBeUndefined();
      expect(dto.status).toBeUndefined();
      expect(res.name).toBe('Bob');
    });

    it("refuses another user's account, whoever asks", async () => {
      for (const token of [validToken, adminToken]) {
        const code = await rpcCode(
          controller.update(
            create(UpdateUserRequestSchema, { id: 'user-456', name: 'Bob' }),
            ctx(token),
          ),
        );
        expect(code).toBe(Code.PermissionDenied);
      }
      expect(userService.update).not.toHaveBeenCalled();
    });

    // Reproduces the gap: a zero value meant "not set", so age could never
    // be set to 0.
    it('writes exactly the masked fields, a zero age included', async () => {
      userService.update.mockResolvedValue(mockUser());
      await controller.update(
        req({ age: 0, name: 'ignored', updateMask: { paths: ['age'] } }),
        ctx(validToken),
      );
      const dto = userService.update.mock.calls[0][1];
      expect(dto.age).toBe(0);
      expect(dto.name).toBeUndefined();
    });

    it('rejects a masked field that cannot be empty, and an unknown path', async () => {
      for (const paths of [['name'], ['roles']]) {
        const code = await rpcCode(
          controller.update(req({ updateMask: { paths } }), ctx(validToken)),
        );
        expect(code).toBe(Code.InvalidArgument);
      }
      expect(userService.update).not.toHaveBeenCalled();
    });

    // Otherwise a suspended user with a live token could lift the suspension.
    it.each([
      ['set fields', { status: 'active' }],
      ['the mask', { status: 'active', updateMask: { paths: ['status'] } }],
    ])('lets nobody write their own status through %s', async (_l, fields) => {
      expect(
        await rpcCode(controller.update(req(fields), ctx(validToken))),
      ).toBe(Code.PermissionDenied);
      expect(userService.update).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'authz.denied',
          resource: 'account:set_status owner=user-123',
        }),
      );
    });
  });

  // ── Replace ──────────────────────────────────────────────────────────────

  describe('replace', () => {
    const req = (status: string) =>
      create(ReplaceUserRequestSchema, {
        id: 'user-123',
        name: 'Alice',
        email: 'alice@example.com',
        status,
      });

    it('needs a status: the owner may restate it, not change it', async () => {
      userService.findById.mockResolvedValue(mockUser());
      userService.update.mockResolvedValue(mockUser());

      expect(await rpcCode(controller.replace(req(''), ctx(validToken)))).toBe(
        Code.InvalidArgument,
      );

      await controller.replace(req(UserStatus.ACTIVE), ctx(validToken));
      expect(userService.update).toHaveBeenCalled();

      const code = await rpcCode(
        controller.replace(req(UserStatus.INACTIVE), ctx(validToken)),
      );
      expect(code).toBe(Code.PermissionDenied);
    });
  });
});
