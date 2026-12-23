import { Test, TestingModule } from '@nestjs/testing';
import { decodePageToken, encodeOffsetPageToken } from '@tropis/shared';
import { create } from '@bufbuild/protobuf';
import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError, type HandlerContext } from '@connectrpc/connect';
import { toConnectError } from '../../../transport/rpc/rpc-errors';
import { AppError } from '../../../kernel/errors';
import { UserRpcController } from '../controllers/user.rpc.controller';
import { UserService } from '../services/user.service';
import { UserSearchService } from '../../user-directory/services/user-search.service';
import { AuthorizationService } from '../../../transport/http/authz/authorization.service';
import {
  POLICY,
  type PolicyPort,
} from '../../../infrastructure/policy/policy.port';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import {
  rpcContextFor,
  withAuthorization,
  type RpcCalls,
} from '../../../transport/rpc/testing/rpc-test-context';
import { TOKEN_VERIFIER } from '../../../kernel/auth/token-verifier.port';
import {
  credentialsFor,
  signAccessToken,
} from '../../auth/__tests__/token-fixtures';
import { UserRole, UserStatus } from '../schemas/user.schema';
import { IUserResponse } from '../interfaces/user.interface';
import {
  CreateUserRequestSchema,
  DeleteUserRequestSchema,
  EmptyRequestSchema,
  FindAllRequestSchema,
  FindByIdRequestSchema,
  FindSimilarRequestSchema,
  ReplaceUserRequestSchema,
  SearchUsersRequestSchema,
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
const viewerToken = signAccessToken({
  sub: 'user-456',
  email: 'bob@example.com',
  roles: [UserRole.VIEWER],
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

type UserRpcServices = Pick<
  UserService,
  | 'create'
  | 'signUp'
  | 'findAll'
  | 'findPage'
  | 'findById'
  | 'update'
  | 'delete'
> &
  Pick<UserSearchService, 'search' | 'findSimilar'>;

describe('UserRpcController', () => {
  let controller: RpcCalls<UserRpcController>;
  let userService: {
    [K in keyof UserRpcServices]: jest.MockedFunction<UserRpcServices[K]>;
  };
  let opaService: { allow: jest.MockedFunction<PolicyPort['allow']> };

  const ctx = (token?: string): HandlerContext =>
    rpcContextFor(credentialsFor(token));

  beforeEach(async () => {
    userService = {
      create: jest.fn(),
      signUp: jest.fn(),
      findAll: jest.fn(),
      findPage: jest.fn(),
      findById: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      search: jest.fn(),
      findSimilar: jest.fn(),
    };

    opaService = {
      allow: jest
        .fn<Promise<boolean>, Parameters<PolicyPort['allow']>>()
        .mockResolvedValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserRpcController,
        RpcAuthzService,
        AuthorizationService,
        { provide: UserService, useValue: userService },
        { provide: UserSearchService, useValue: userService },
        { provide: POLICY, useValue: opaService },
        { provide: TOKEN_VERIFIER, useValue: {} },
      ],
    }).compile();

    controller = withAuthorization(
      module.get(UserRpcController),
      module.get(AuthorizationService),
    );
  });

  // ── Create ───────────────────────────────────────────────────────────────

  describe('create', () => {
    const request = (extra = {}) =>
      create(CreateUserRequestSchema, {
        name: 'Alice',
        email: 'alice@example.com',
        password: 'pass1234',
        ...extra,
      });

    // Reproduces the cross-tenant sign-up: an anonymous Create went straight
    // to UserService.create in whatever tenant X-Tenant-ID named.
    it('runs an anonymous create as self sign-up, admitted by the sign-up policy', async () => {
      userService.signUp.mockResolvedValue(mockUser());

      const res = await controller.create(
        request(),
        rpcContextFor({}, { 'x-forwarded-for': '203.0.113.9, 10.0.0.2' }),
      );

      expect(res.id).toBe('user-123');
      expect(res.loginCount).toBe(3);
      expect(userService.create).not.toHaveBeenCalled();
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

    it('propagates a sign-up refusal', async () => {
      userService.signUp.mockRejectedValue(
        new AppError('TENANT_SIGNUP_CLOSED'),
      );
      expect(await rpcCode(controller.create(request(), ctx()))).toBe(
        Code.PermissionDenied,
      );
    });

    it('lets a caller holding user:create create without the sign-up policy', async () => {
      userService.create.mockResolvedValue(mockUser());

      await controller.create(
        request({ age: 30, idempotencyKey: 'key-1' }),
        ctx(adminToken),
      );

      expect(userService.signUp).not.toHaveBeenCalled();
      expect(userService.create).toHaveBeenCalledWith(
        expect.objectContaining({ age: 30, idempotencyKey: 'key-1' }),
        'user:admin-1',
      );
      expect(opaService.allow).toHaveBeenCalledWith(
        expect.objectContaining({ resource: 'user', action: 'create' }),
      );
    });

    it('treats a signed-in caller without user:create as self sign-up', async () => {
      opaService.allow.mockResolvedValue(false);
      userService.signUp.mockResolvedValue(mockUser());

      await controller.create(request(), ctx(viewerToken));

      expect(userService.create).not.toHaveBeenCalled();
      expect(userService.signUp).toHaveBeenCalled();
    });

    it('rejects an invalid token instead of treating it as anonymous', async () => {
      expect(
        await rpcCode(controller.create(request(), ctx(expiredToken))),
      ).toBe(Code.Unauthenticated);
      expect(userService.signUp).not.toHaveBeenCalled();
    });
  });

  // ── FindAll ──────────────────────────────────────────────────────────────

  describe('findAll', () => {
    it('returns paginated shape with defaults', async () => {
      userService.findAll.mockResolvedValue({
        data: [mockUser()],
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
      });

      const res = await controller.findAll(
        create(FindAllRequestSchema),
        ctx(validToken),
      );

      expect(res.users).toHaveLength(1);
      expect(res.total).toBe(1);
      expect(res.totalPages).toBe(1);
      expect(userService.findAll).toHaveBeenCalledWith(1, 20);
      expect(opaService.allow).toHaveBeenCalledWith(
        expect.objectContaining({ resource: 'user', action: 'list' }),
      );
    });

    it('passes through page and limit', async () => {
      userService.findAll.mockResolvedValue({
        data: [],
        total: 0,
        page: 2,
        limit: 5,
        totalPages: 0,
      });

      await controller.findAll(
        create(FindAllRequestSchema, { page: 2, limit: 5 }),
        ctx(validToken),
      );

      expect(userService.findAll).toHaveBeenCalledWith(2, 5);
    });
  });

  // ── FindById ─────────────────────────────────────────────────────────────

  describe('findById', () => {
    it('maps user to the contract shape', async () => {
      userService.findById.mockResolvedValue(mockUser({ age: 30 }));

      const res = await controller.findById(
        create(FindByIdRequestSchema, { id: 'user-123' }),
        ctx(validToken),
      );

      expect(res.id).toBe('user-123');
      expect(res.age).toBe(30);
    });

    it('carries the record timestamps as proto Timestamps', async () => {
      userService.findById.mockResolvedValue(
        mockUser({
          createdAt: '2026-09-30T08:15:00.000Z',
          updatedAt: '2026-10-01T09:00:00.500Z',
        }),
      );

      const res = await controller.findById(
        create(FindByIdRequestSchema, { id: 'user-123' }),
        ctx(validToken),
      );

      const iso = (t: unknown) => timestampDate(t as Timestamp).toISOString();
      expect(iso(res.createdAt)).toBe('2026-09-30T08:15:00.000Z');
      expect(iso(res.updatedAt)).toBe('2026-10-01T09:00:00.500Z');
    });

    it('leaves the timestamps unset when the record has none', async () => {
      userService.findById.mockResolvedValue(mockUser());
      const res = await controller.findById(
        create(FindByIdRequestSchema, { id: 'user-123' }),
        ctx(validToken),
      );
      expect(res.createdAt).toBeUndefined();
      expect(res.updatedAt).toBeUndefined();
    });

    it("rejects a non-admin reading someone else's record", async () => {
      const code = await rpcCode(
        controller.findById(
          create(FindByIdRequestSchema, { id: 'user-123' }),
          ctx(viewerToken),
        ),
      );
      expect(code).toBe(Code.PermissionDenied);
      expect(userService.findById).not.toHaveBeenCalled();
    });
  });

  describe('read methods require authentication', () => {
    // Every read method returns user records, so one reachable without
    // credentials lets a caller dump every user's email.
    it.each([
      [
        'findAll',
        () => controller.findAll(create(FindAllRequestSchema), ctx()),
      ],
      [
        'findById',
        () =>
          controller.findById(
            create(FindByIdRequestSchema, { id: 'user-123' }),
            ctx(),
          ),
      ],
      [
        'search',
        () =>
          controller.search(
            create(SearchUsersRequestSchema, { query: 'a', size: 5 }),
            ctx(),
          ),
      ],
      [
        'findSimilar',
        () =>
          controller.findSimilar(
            create(FindSimilarRequestSchema, { userId: 'user-123' }),
            ctx(),
          ),
      ],
    ])('%s rejects an unauthenticated call', async (_name, call) => {
      expect(await rpcCode(call())).toBe(Code.Unauthenticated);
    });

    it('findAll clamps an oversized limit', async () => {
      userService.findAll.mockResolvedValue({
        data: [],
        total: 0,
        page: 1,
        limit: 100,
        totalPages: 0,
      });
      await controller.findAll(
        create(FindAllRequestSchema, { page: 1, limit: 100000 }),
        ctx(validToken),
      );
      expect(userService.findAll).toHaveBeenCalledWith(1, 100);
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

    it('rejects an expired token with UNAUTHENTICATED', async () => {
      const code = await rpcCode(
        controller.getMe(create(EmptyRequestSchema), ctx(expiredToken)),
      );
      expect(code).toBe(Code.Unauthenticated);
    });

    it('rejects an invalid token with UNAUTHENTICATED', async () => {
      const code = await rpcCode(
        controller.getMe(create(EmptyRequestSchema), ctx('not-a-token')),
      );
      expect(code).toBe(Code.Unauthenticated);
    });
  });

  // ── Update ───────────────────────────────────────────────────────────────

  describe('update', () => {
    const req = (fields = {}) =>
      create(UpdateUserRequestSchema, { id: 'user-123', ...fields });

    it('rejects a call without a token', async () => {
      const code = await rpcCode(
        controller.update(req({ name: 'Bob' }), ctx()),
      );
      expect(code).toBe(Code.Unauthenticated);
    });

    it('rejects an invalid token', async () => {
      const code = await rpcCode(
        controller.update(req({ name: 'Bob' }), ctx('not-a-token')),
      );
      expect(code).toBe(Code.Unauthenticated);
    });

    it('passes only the set fields to UserService when OPA allows', async () => {
      userService.update.mockResolvedValue(mockUser({ name: 'Bob' }));

      const res = await controller.update(
        req({ name: 'Bob' }),
        ctx(validToken),
      );

      expect(opaService.allow).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'update' }),
      );
      const dto = userService.update.mock.calls[0][1];
      expect(dto).toEqual(expect.objectContaining({ name: 'Bob' }));
      expect(dto.email).toBeUndefined();
      expect(dto.status).toBeUndefined();
      expect(res.name).toBe('Bob');
    });

    it('rejects when OPA denies', async () => {
      opaService.allow.mockResolvedValue(false);

      const code = await rpcCode(
        controller.update(
          create(UpdateUserRequestSchema, { id: 'user-456', name: 'Bob' }),
          ctx(viewerToken),
        ),
      );
      expect(code).toBe(Code.PermissionDenied);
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

    it('keeps an admin check on status written through the mask', async () => {
      const code = await rpcCode(
        controller.update(
          req({ status: 'active', updateMask: { paths: ['status'] } }),
          ctx(validToken),
        ),
      );
      expect(code).toBe(Code.PermissionDenied);
    });

    it('lets only an admin write status', async () => {
      const code = await rpcCode(
        controller.update(req({ status: 'active' }), ctx(validToken)),
      );
      expect(code).toBe(Code.PermissionDenied);

      userService.update.mockResolvedValue(mockUser());
      await controller.update(req({ status: 'inactive' }), ctx(adminToken));
      expect(userService.update).toHaveBeenCalledWith(
        'user-123',
        expect.objectContaining({ status: 'inactive' }),
        {
          userId: 'admin-1',
          currentPassword: undefined,
          ip: expect.any(String) as unknown,
        },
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

    it('rejects an omitted (empty) status as INVALID_ARGUMENT', async () => {
      const code = await rpcCode(controller.replace(req(''), ctx(validToken)));
      expect(code).toBe(Code.InvalidArgument);
    });

    it('lets a non-admin restate the current status but not change it', async () => {
      userService.findById.mockResolvedValue(mockUser());
      userService.update.mockResolvedValue(mockUser());

      await controller.replace(req(UserStatus.ACTIVE), ctx(validToken));
      expect(userService.update).toHaveBeenCalled();

      const code = await rpcCode(
        controller.replace(req(UserStatus.INACTIVE), ctx(validToken)),
      );
      expect(code).toBe(Code.PermissionDenied);
    });
  });

  // ── Delete ───────────────────────────────────────────────────────────────

  describe('delete', () => {
    const req = create(DeleteUserRequestSchema, { id: 'user-123' });

    it('rejects a call without a token', async () => {
      expect(await rpcCode(controller.delete(req, ctx()))).toBe(
        Code.Unauthenticated,
      );
    });

    it('returns success when OPA allows', async () => {
      userService.delete.mockResolvedValue(undefined);

      const res = await controller.delete(req, ctx(validToken));

      expect(opaService.allow).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'delete' }),
      );
      expect(userService.delete).toHaveBeenCalledWith('user-123');
      expect(res.success).toBe(true);
    });

    it('rejects when OPA denies', async () => {
      opaService.allow.mockResolvedValue(false);

      expect(await rpcCode(controller.delete(req, ctx(viewerToken)))).toBe(
        Code.PermissionDenied,
      );
      expect(userService.delete).not.toHaveBeenCalled();
    });
  });

  // ── Search ───────────────────────────────────────────────────────────────

  describe('search', () => {
    it('returns a flat users page', async () => {
      userService.search.mockResolvedValue([
        mockUser(),
        mockUser({ id: 'user-456' }),
      ]);

      const res = await controller.search(
        create(SearchUsersRequestSchema, { query: 'alice', size: 10 }),
        ctx(validToken),
      );

      expect(res.users).toHaveLength(2);
      expect(res.total).toBe(2);
      expect(userService.search).toHaveBeenCalledWith('alice', 10);
    });
  });

  // ── FindSimilar ──────────────────────────────────────────────────────────

  describe('findSimilar', () => {
    it('returns similar users with the default limit', async () => {
      userService.findSimilar.mockResolvedValue([mockUser({ id: 'user-456' })]);

      const res = await controller.findSimilar(
        create(FindSimilarRequestSchema, { userId: 'user-123' }),
        ctx(validToken),
      );

      expect(res.users).toHaveLength(1);
      expect(userService.findSimilar).toHaveBeenCalledWith('user-123', 5);
    });
  });

  // ── AIP-158 pagination ───────────────────────────────────────────────────

  describe('page_size and page_token', () => {
    const page = (p: number, totalPages: number, total = 0, rows = 2) => ({
      data: Array.from({ length: rows }, () => mockUser()),
      total,
      page: p,
      limit: 2,
      totalPages,
    });

    const keyset = (
      ids: string[],
      total: number,
      next: { after: string; served: number } | null = null,
    ) => ({
      data: ids.map((id) => mockUser({ id })),
      total,
      next,
    });

    it('serves the first page by keyset and a token for the next one', async () => {
      userService.findPage.mockResolvedValue(
        keyset(['u5', 'u4'], 5, { after: 'u4', served: 2 }),
      );

      const res = await controller.findAll(
        create(FindAllRequestSchema, { pageSize: 2 }),
        ctx(validToken),
      );

      expect(userService.findPage).toHaveBeenCalledWith(2, undefined);
      expect(userService.findAll).not.toHaveBeenCalled();
      expect(res.totalSize).toBe(5);
      expect(decodePageToken(res.nextPageToken ?? '')).toEqual({
        keyset: { after: 'u4', served: 2 },
      });
    });

    it('follows the token to the next page and ends with an empty token', async () => {
      userService.findPage.mockResolvedValueOnce(
        keyset(['u3', 'u2'], 3, { after: 'u2', served: 2 }),
      );
      const first = await controller.findAll(
        create(FindAllRequestSchema, { pageSize: 2 }),
        ctx(validToken),
      );
      userService.findPage.mockResolvedValueOnce(keyset(['u1'], 3));

      const second = await controller.findAll(
        create(FindAllRequestSchema, {
          pageSize: 2,
          pageToken: first.nextPageToken,
          page: 9,
          limit: 50,
        }),
        ctx(validToken),
      );

      expect(userService.findPage).toHaveBeenLastCalledWith(2, {
        after: 'u2',
        served: 2,
      });
      expect(second.nextPageToken).toBe('');
    });

    // The token's offset used to be turned into a page number of the new
    // size, so changing page_size repeated rows; a keyset token carries the
    // last row itself, whatever the next page's size.
    it('continues after the last row when page_size changes between calls', async () => {
      userService.findPage.mockResolvedValueOnce(
        keyset(['u9', 'u8', 'u7'], 10, { after: 'u7', served: 3 }),
      );
      const first = await controller.findAll(
        create(FindAllRequestSchema, { pageSize: 3 }),
        ctx(validToken),
      );
      userService.findPage.mockResolvedValueOnce(keyset([], 10));
      await controller.findAll(
        create(FindAllRequestSchema, {
          pageSize: 5,
          pageToken: first.nextPageToken,
        }),
        ctx(validToken),
      );
      expect(userService.findPage).toHaveBeenLastCalledWith(5, {
        after: 'u7',
        served: 3,
      });
    });

    it('serves an offset token from before keyset paging at its offset, then hands out a keyset token', async () => {
      userService.findAll.mockResolvedValueOnce({
        data: [mockUser({ id: 'u6' }), mockUser({ id: 'u5' })],
        total: 9,
        page: 1,
        limit: 2,
        totalPages: 5,
      });

      const res = await controller.findAll(
        create(FindAllRequestSchema, {
          pageSize: 2,
          pageToken: encodeOffsetPageToken(4),
        }),
        ctx(validToken),
      );

      expect(userService.findAll).toHaveBeenCalledWith(1, 2, 4);
      expect(decodePageToken(res.nextPageToken ?? '')).toEqual({
        keyset: { after: 'u5', served: 6 },
      });
    });

    it('rejects a page token it did not issue', async () => {
      expect(
        await rpcCode(
          controller.findAll(
            create(FindAllRequestSchema, { pageToken: 'forged' }),
            ctx(validToken),
          ),
        ),
      ).toBe(Code.InvalidArgument);
      expect(userService.findAll).not.toHaveBeenCalled();
    });

    it('prefers page_size over the deprecated size and limit', async () => {
      userService.search.mockResolvedValue([mockUser()]);
      userService.findSimilar.mockResolvedValue([mockUser()]);

      const found = await controller.search(
        create(SearchUsersRequestSchema, { query: 'a', size: 9, pageSize: 3 }),
        ctx(validToken),
      );
      await controller.findSimilar(
        create(FindSimilarRequestSchema, {
          userId: 'user-123',
          limit: 9,
          pageSize: 4,
        }),
        ctx(validToken),
      );

      expect(userService.search).toHaveBeenCalledWith('a', 3);
      expect(userService.findSimilar).toHaveBeenCalledWith('user-123', 4);
      expect(found.totalSize).toBe(1);
      expect(found.nextPageToken).toBe('');
    });
  });
});
