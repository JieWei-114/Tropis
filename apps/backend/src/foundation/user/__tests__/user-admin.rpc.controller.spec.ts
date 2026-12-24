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
import {
  DeleteUserRequestSchema,
  PurgeUserRequestSchema,
  GetUserRequestSchema,
  ListOnboardingRequestSchema,
  ListSimilarUsersRequestSchema,
  ListUsersRequestSchema,
  SearchUsersRequestSchema,
  SetUserRolesRequestSchema,
  UpdateUserRequestSchema,
  CreateUserRequestSchema,
} from '../../../gen/user/admin/v1/user_admin_pb';
import { OnboardingService } from '../../onboarding/services/onboarding.service';
import { UserSearchService } from '../../user-directory/services/user-search.service';
import { UserAdminRpcController } from '../controllers/user-admin.rpc.controller';
import { UserRole, UserStatus } from '../constants/user.enums';
import type { IUserResponse } from '../interfaces/user.interface';
import { UserService } from '../services/user.service';

const user = (id: string, roles = [UserRole.MEMBER]): IUserResponse => ({
  id,
  name: 'Alice',
  email: 'alice@example.com',
  status: UserStatus.ACTIVE,
  roles,
  loginCount: 3,
  createdAt: '2026-01-02T03:04:05.000Z',
});

const token = (role: UserRole, sub = 'admin-1') =>
  signAccessToken({ sub, email: `${sub}@example.com`, roles: [role] });

const codeOf = async (call: Promise<unknown>): Promise<Code | 'ok'> => {
  try {
    await call;
    return 'ok';
  } catch (err) {
    const mapped = toConnectError(err);
    expect(mapped).toBeInstanceOf(ConnectError);
    return mapped.code;
  }
};

// Decided by the rules that ship, so these are what each role really gets.
describe('UserAdminRpcController', () => {
  let controller: RpcCalls<UserAdminRpcController>;
  let users: Record<
    | 'findPage'
    | 'findById'
    | 'findMember'
    | 'create'
    | 'update'
    | 'delete'
    | 'erase'
    | 'updateRoles',
    jest.Mock
  >;
  let directory: { search: jest.Mock; findSimilar: jest.Mock };
  let onboarding: { summary: jest.Mock };
  let audit: { record: jest.Mock };

  const as = (role?: UserRole): HandlerContext =>
    rpcContextFor(credentialsFor(role && token(role)));
  const admin = () => as(UserRole.ADMIN);

  beforeEach(async () => {
    users = {
      findPage: jest.fn(),
      findById: jest.fn((id: string) => Promise.resolve(user(id))),
      findMember: jest.fn().mockResolvedValue({ roles: [UserRole.MEMBER] }),
      create: jest.fn().mockResolvedValue(user('new')),
      update: jest.fn((id: string) => Promise.resolve(user(id))),
      delete: jest.fn().mockResolvedValue(undefined),
      erase: jest.fn().mockResolvedValue(undefined),
      updateRoles: jest.fn().mockResolvedValue(undefined),
    };
    directory = {
      search: jest.fn().mockResolvedValue([user('hit')]),
      findSimilar: jest.fn().mockResolvedValue([user('near')]),
    };
    onboarding = { summary: jest.fn() };
    audit = { record: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserAdminRpcController,
        RpcAuthzService,
        AuthorizationService,
        { provide: UserService, useValue: users },
        { provide: UserSearchService, useValue: directory },
        { provide: OnboardingService, useValue: onboarding },
        { provide: AuditLogService, useValue: audit },
        { provide: POLICY, useValue: await shippedPolicy() },
        { provide: TOKEN_VERIFIER, useValue: {} },
      ],
    }).compile();
    controller = withAuthorization(
      module.get(UserAdminRpcController),
      module.get(AuthorizationService),
    );
  });

  const calls: [string, (ctx: HandlerContext) => Promise<unknown>][] = [
    [
      'listUsers',
      (c) => controller.listUsers(create(ListUsersRequestSchema), c),
    ],
    [
      'getUser',
      (c) => controller.getUser(create(GetUserRequestSchema, { id: 'u2' }), c),
    ],
    [
      'searchUsers',
      (c) => controller.searchUsers(create(SearchUsersRequestSchema), c),
    ],
    [
      'listSimilarUsers',
      (c) =>
        controller.listSimilarUsers(
          create(ListSimilarUsersRequestSchema, { userId: 'u2' }),
          c,
        ),
    ],
    [
      'createUser',
      (c) =>
        controller.createUser(
          create(CreateUserRequestSchema, {
            name: 'Al',
            email: 'al@example.com',
            password: 'pass1234',
          }),
          c,
        ),
    ],
    [
      'updateUser',
      (c) =>
        controller.updateUser(
          create(UpdateUserRequestSchema, {
            id: 'u2',
            name: 'Al',
            updateMask: { paths: ['name'] },
          }),
          c,
        ),
    ],
    [
      'deleteUser',
      (c) =>
        controller.deleteUser(create(DeleteUserRequestSchema, { id: 'u2' }), c),
    ],
    [
      'purgeUser',
      (c) =>
        controller.purgeUser(create(PurgeUserRequestSchema, { id: 'u2' }), c),
    ],
    [
      'setUserRoles',
      (c) =>
        controller.setUserRoles(
          create(SetUserRolesRequestSchema, { id: 'u2', roles: ['viewer'] }),
          c,
        ),
    ],
    [
      'listOnboarding',
      (c) => controller.listOnboarding(create(ListOnboardingRequestSchema), c),
    ],
  ];

  // The operator runs the platform; the people of a tenant are its admins'.
  it.each(calls)('%s is for admins only', async (_name, call) => {
    users.findPage.mockResolvedValue({ data: [], total: 0, next: null });
    onboarding.summary.mockResolvedValue({
      available: true,
      summary: {},
      items: [],
    });
    expect(await codeOf(call(as()))).toBe(Code.Unauthenticated);
    for (const role of [
      UserRole.MEMBER,
      UserRole.VIEWER,
      UserRole.EDITOR,
      UserRole.OPERATOR,
    ]) {
      expect(await codeOf(call(as(role)))).toBe(Code.PermissionDenied);
    }
    expect(await codeOf(call(admin()))).toBe('ok');
  });

  it('pages by keyset behind an opaque token', async () => {
    const position = { after: 'a'.repeat(24), served: 2 };
    users.findPage.mockResolvedValueOnce({
      data: [user('u1'), user('u2')],
      total: 5,
      next: position,
    });
    const first = await controller.listUsers(
      create(ListUsersRequestSchema, { pageSize: 2 }),
      admin(),
    );
    expect(users.findPage).toHaveBeenLastCalledWith(2, undefined);
    expect(first).toMatchObject({ totalSize: 5 });

    users.findPage.mockResolvedValueOnce({ data: [], total: 2, next: null });
    const last = await controller.listUsers(
      create(ListUsersRequestSchema, {
        pageSize: 5000,
        pageToken: first.nextPageToken,
      }),
      admin(),
    );
    expect(users.findPage).toHaveBeenLastCalledWith(100, position);
    expect(last.nextPageToken).toBe('');
  });

  it('refuses a page token it did not issue', async () => {
    const call = controller.listUsers(
      create(ListUsersRequestSchema, { pageToken: 'garbage' }),
      admin(),
    );
    expect(await codeOf(call)).toBe(Code.InvalidArgument);
    expect(users.findPage).not.toHaveBeenCalled();
  });

  it('maps a user with its roles and timestamps', async () => {
    const res = await controller.getUser(
      create(GetUserRequestSchema, { id: 'u2' }),
      admin(),
    );
    expect(res).toMatchObject({
      id: 'u2',
      roles: ['member'],
      status: 'active',
      createTime: { seconds: 1767323045n },
      updateTime: undefined,
    });
  });

  it('creates in the name of the admin, so a retried key finds the same user', async () => {
    await controller.createUser(
      create(CreateUserRequestSchema, {
        name: 'Al',
        email: 'al@example.com',
        password: 'pass1234',
        idempotencyKey: 'k1',
      }),
      admin(),
    );
    expect(users.create).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'k1' }),
      'user:admin-1',
    );
  });

  it('writes the masked fields only, status included, and needs a mask', async () => {
    await controller.updateUser(
      create(UpdateUserRequestSchema, {
        id: 'u2',
        name: 'ignored',
        status: 'inactive',
        updateMask: { paths: ['status'] },
      }),
      admin(),
    );
    const [id, patch, by] = users.update.mock.calls[0] as unknown[];
    expect(id).toBe('u2');
    expect(patch).toEqual({ status: 'inactive' });
    expect(by).toMatchObject({ userId: 'admin-1' });

    expect(
      await codeOf(
        controller.updateUser(
          create(UpdateUserRequestSchema, { id: 'u2', name: 'x' }),
          admin(),
        ),
      ),
    ).toBe(Code.InvalidArgument);
    expect(users.update).toHaveBeenCalledTimes(1);
  });

  it('replaces roles and answers the user as it is now', async () => {
    users.findById.mockResolvedValue(user('u2', [UserRole.VIEWER]));
    const res = await controller.setUserRoles(
      create(SetUserRolesRequestSchema, { id: 'u2', roles: ['viewer'] }),
      admin(),
    );
    expect(users.updateRoles).toHaveBeenCalledWith('u2', ['viewer']);
    expect(res.roles).toEqual(['viewer']);
  });

  it.each([[['operator']], [['admin', 'operator']], [['root']], [[]]])(
    'refuses to give %j',
    async (roles) => {
      expect(
        await codeOf(
          controller.setUserRoles(
            create(SetUserRolesRequestSchema, { id: 'u2', roles }),
            admin(),
          ),
        ),
      ).toBe(Code.InvalidArgument);
      expect(users.updateRoles).not.toHaveBeenCalled();
    },
  );

  // A tenant admin who could reset an operator's password would become one.
  it.each(['updateUser', 'deleteUser', 'setUserRoles'])(
    '%s refuses the account of an operator, and records the attempt',
    async (name) => {
      users.findMember.mockResolvedValue({
        roles: [UserRole.ADMIN, UserRole.OPERATOR],
      });
      const call = calls.find(([n]) => n === name)![1];

      expect(await codeOf(call(admin()))).toBe(Code.PermissionDenied);

      for (const write of [users.update, users.delete, users.updateRoles]) {
        expect(write).not.toHaveBeenCalled();
      }
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'authz.denied',
          resource: 'user:manage_operator',
        }),
      );
    },
  );

  it('maps the onboarding summary', async () => {
    onboarding.summary.mockResolvedValue({
      available: true,
      summary: { running: 1, completed: 2, failed: 0 },
      items: [
        {
          workflowId: 'w1',
          userId: 'u2',
          status: 'COMPLETED',
          startTime: '2026-01-02T03:04:05.000Z',
          closeTime: null,
        },
      ],
    });
    const res = await controller.listOnboarding(
      create(ListOnboardingRequestSchema),
      admin(),
    );
    expect(res).toMatchObject({
      available: true,
      completed: 2,
      runs: [
        {
          workflowId: 'w1',
          startTime: { seconds: 1767323045n },
          closeTime: undefined,
        },
      ],
    });
  });
});
