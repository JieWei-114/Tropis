import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryModule } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { fromBinary } from '@bufbuild/protobuf';
import { createAsyncIterable } from '@connectrpc/connect/protocol';
import { FileDescriptorProtoSchema } from '@bufbuild/protobuf/wkt';
import {
  Code,
  ConnectError,
  createClient,
  type Transport,
} from '@connectrpc/connect';
import {
  createConnectTransport,
  createGrpcTransport,
  createGrpcWebTransport,
} from '@connectrpc/connect-node';
import { AppError } from '../../../kernel/errors';
import { TOKEN_VERIFIER } from '../../../kernel/auth/token-verifier.port';
import { AuthService as AuthDomainService } from '../../../foundation/auth/services/auth.service';
import {
  signAccessToken,
  testTokenVerifier,
} from '../../../foundation/auth/__tests__/token-fixtures';
import { TOKEN_REVOKED_KEY } from '../../../foundation/auth/constants/auth.constants';
import { RpcServer, type RpcServerAddresses } from '../rpc-server.service';
import { RpcAuthzService } from '../rpc-authz.service';
import { AuthorizationService } from '../../http/authz/authorization.service';
import { UserSearchService } from '../../../foundation/user-directory/services/user-search.service';
import { POLICY } from '../../../infrastructure/policy/policy.port';
import { FLAGS } from '../../../infrastructure/flags/flags.port';
import { flagsWithout } from '../../../infrastructure/flags/__tests__/flags-with';
import { RATE_LIMIT } from '../../../infrastructure/ratelimit/ratelimit.port';
import { HUMAN_CHECK } from '../../../infrastructure/human-check/human-check.port';
import { InMemoryRateLimitAdapter } from '../../../infrastructure/ratelimit/__tests__/in-memory-ratelimit.adapter';
import { LoginLockoutService } from '../../../foundation/auth/services/login-lockout.service';
import { TenantContext } from '../../../kernel/tenant/tenant.context';
import { AuditLogService } from '../../../common/audit/audit-log.service';
import { AUDIT_OUTCOME } from '../../../common/audit/audit.constants';
import { hashEmail } from '../../../kernel/observability/redaction';
import { UserService } from '../../../foundation/user/services/user.service';
import { UserRpcController } from '../../../foundation/user/controllers/user.rpc.controller';
import { OnboardingService } from '../../../foundation/onboarding/services/onboarding.service';
import { UserAdminRpcController } from '../../../foundation/user/controllers/user-admin.rpc.controller';
import { UserInternalRpcController } from '../../../foundation/user/controllers/user-internal.rpc.controller';
import { AuthRpcController } from '../../../foundation/auth/controllers/auth.rpc.controller';
import { HealthRpcController } from '../../../foundation/health/controllers/health.rpc.controller';
import { UserStatus } from '../../../foundation/user/constants/user.enums';
import { UserService as UserServiceDesc } from '../../../gen/user/v1/user_pb';
import { UserAdminService } from '../../../gen/user/admin/v1/user_admin_pb';
import { UserInternalService } from '../../../gen/user/internal/v1/user_internal_pb';
import { AuthService } from '../../../gen/auth/v1/auth_pb';
import { HealthService } from '../../../gen/health/v1/health_pb';
import {
  Health,
  HealthCheckResponse_ServingStatus,
} from '../../../gen/grpc/health/v1/health_pb';
import * as reflectionV1 from '../../../gen/grpc/reflection/v1/reflection_pb';
import * as reflectionV1alpha from '../../../gen/grpc/reflection/v1alpha/reflection_pb';
import {
  BadRequestSchema,
  ErrorInfoSchema,
} from '../../../gen/google/rpc/error_details_pb';
import {
  ALLOWED,
  DENIED,
  policyMock,
} from '../../../infrastructure/policy/__tests__/policy-doubles';

const SERVICE_TOKEN = 'internal-secret';
const ALLOWED_ORIGIN = 'http://localhost:5173';
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const traceparent = (traceId = TRACE_ID) => `00-${traceId}-00f067aa0ba902b7-01`;

const token = (claims: Record<string, unknown>) =>
  signAccessToken({ sub: 'user-1', roles: ['admin'], ...claims });

const mockUser = {
  id: 'user-1',
  name: 'Alice',
  email: 'alice@example.com',
  status: UserStatus.ACTIVE,
  roles: [],
  loginCount: 2,
};

/**
 * Boots the real RpcServer on ephemeral ports with the real handlers and
 * interceptors, and mocked domain services, then calls it over the wire with
 * each protocol it speaks.
 */
describe('RpcServer (live listeners)', () => {
  let moduleRef: TestingModule;
  let server: RpcServer;
  let ports: Required<RpcServerAddresses>;
  let tenantCtx: TenantContext;
  const userService = {
    findPage: jest.fn(),
    create: jest.fn(),
    signUp: jest.fn(),
    update: jest.fn(),
    findById: jest.fn(),
    findAccountByEmail: jest.fn(),
  };
  const onboarding = { watch: jest.fn() };
  const auditLog = { record: jest.fn() };
  const policy = policyMock();
  const lockout = { assertRpcLoginAllowed: jest.fn() };
  const humanCheck = { verify: jest.fn() };
  const authDomain = { loginAccessOnly: jest.fn() };
  let verifier: ReturnType<typeof testTokenVerifier>;

  const url = (port: number) => `http://127.0.0.1:${port}`;
  const connect = (port: number): Transport =>
    createConnectTransport({ baseUrl: url(port), httpVersion: '1.1' });
  const grpc = (port: number): Transport =>
    createGrpcTransport({ baseUrl: url(port) });
  const grpcWeb = (port: number): Transport =>
    createGrpcWebTransport({ baseUrl: url(port), httpVersion: '1.1' });

  const adminClient = () =>
    createClient(UserAdminService, connect(ports.adminPort));

  let rateLimit: InMemoryRateLimitAdapter;
  let settings: Record<string, unknown>;
  const defaultSettings = (): Record<string, unknown> => ({
    SERVICE_TOKEN,
    RATE_LIMIT_TTL_MS: 60_000,
    RATE_LIMIT_DEFAULT: 1000,
    RATE_LIMIT_TENANT: 1000,
    RATE_LIMIT_AUTH: 1000,
    RATE_LIMIT_REFRESH: 1000,
  });

  const start = async (
    reflection: boolean,
    overrides: Record<string, unknown> = {},
    maxInFlight = 64,
  ) => {
    verifier = testTokenVerifier();
    rateLimit = new InMemoryRateLimitAdapter();
    settings = { ...defaultSettings(), ...overrides };
    moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [
        RpcServer,
        RpcAuthzService,
        AuthorizationService,
        TenantContext,
        UserRpcController,
        UserAdminRpcController,
        UserInternalRpcController,
        AuthRpcController,
        HealthRpcController,
        { provide: UserService, useValue: userService },
        { provide: UserSearchService, useValue: {} },
        { provide: OnboardingService, useValue: onboarding },
        { provide: AuditLogService, useValue: auditLog },
        { provide: POLICY, useValue: policy },
        { provide: LoginLockoutService, useValue: lockout },
        { provide: AuthDomainService, useValue: authDomain },
        { provide: TOKEN_VERIFIER, useValue: verifier.verifier },
        { provide: RATE_LIMIT, useValue: rateLimit },
        { provide: HUMAN_CHECK, useValue: humanCheck },
        { provide: FLAGS, useValue: flagsWithout() },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: (key: string) => {
              if (!(key in settings)) throw new Error(`${key} not set`);
              return settings[key];
            },
            get: (key: string) => settings[key],
          },
        },
      ],
    }).compile();
    server = moduleRef.get(RpcServer);
    tenantCtx = moduleRef.get(TenantContext);
    ports = (await server.start({
      publicPort: 0,
      adminPort: 0,
      internalPort: 0,
      host: '127.0.0.1',
      reflection,
      corsOrigins: [ALLOWED_ORIGIN],
      maxInFlight,
    })) as Required<RpcServerAddresses>;
  };

  const expectCode = async (promise: Promise<unknown>, code: Code) => {
    const err = await promise.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConnectError);
    expect((err as ConnectError).code).toBe(code);
    return err as ConnectError;
  };

  beforeEach(() => {
    jest.resetAllMocks();
    policy.decide.mockResolvedValue(ALLOWED);
    humanCheck.verify.mockResolvedValue(true);
    lockout.assertRpcLoginAllowed.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await server?.stop();
    await moduleRef?.close();
  });

  describe('with reflection', () => {
    beforeEach(() => start(true));

    it('answers gRPC over h2c with the token, tenant and correlation id bound', async () => {
      userService.findById.mockImplementation(() =>
        Promise.resolve({ ...mockUser, name: tenantCtx.tenantId }),
      );
      let requestId: string | null = null;
      const res = await createClient(
        UserServiceDesc,
        grpc(ports.publicPort),
      ).getMe(
        {},
        {
          headers: {
            authorization: `Bearer ${token({ tenantId: 'acme' })}`,
            traceparent: traceparent(),
            'x-request-id': 'req-42',
          },
          onHeader: (h) => (requestId = h.get('x-request-id')),
        },
      );

      expect(res.name).toBe('acme');
      // The correlation id is the trace id; a caller's x-request-id is never adopted.
      expect(requestId).toBe(TRACE_ID);
      expect(policy.decide).toHaveBeenCalledWith(
        expect.objectContaining({
          resource: { type: 'account', owner: 'user-1' },
          action: 'read',
        }),
      );
    });

    describe('a server stream', () => {
      const watch = async (userId: string) => {
        const seen: string[] = [];
        const runs = createClient(
          UserAdminService,
          connect(ports.adminPort),
        ).watchOnboarding(
          { userId },
          { headers: { authorization: `Bearer ${token({})}` } },
        );
        for await (const run of runs) seen.push(run.status);
        return seen;
      };

      it('sends each message of the handler, in the caller tenant', async () => {
        onboarding.watch.mockImplementation(function* () {
          yield { workflowId: 'w', userId: 'u1', status: 'RUNNING' };
          yield { workflowId: 'w', userId: 'u1', status: 'COMPLETED' };
        });
        expect(await watch('u1')).toEqual(['RUNNING', 'COMPLETED']);
        expect(onboarding.watch).toHaveBeenCalledWith(
          'acme',
          'u1',
          expect.any(AbortSignal),
        );
      });

      it('answers NOT_FOUND when there is nothing to watch', async () => {
        onboarding.watch.mockImplementation(function* () {});
        await expectCode(watch('u1'), Code.NotFound);
      });

      // Only unary requests used to be checked against their rules.
      it('validates the request and asks the policy like a unary call', async () => {
        await expectCode(watch(''), Code.InvalidArgument);
        policy.decide.mockResolvedValue(DENIED);
        await expectCode(watch('u1'), Code.PermissionDenied);
        expect(onboarding.watch).not.toHaveBeenCalled();
      });
    });

    it('answers gRPC-Web over HTTP/1.1 and keeps handler error codes', async () => {
      authDomain.loginAccessOnly.mockRejectedValue(
        new AppError('AUTH_INVALID_CREDENTIALS'),
      );
      const err = await expectCode(
        createClient(AuthService, grpcWeb(ports.publicPort)).login(
          { email: 'nobody@example.com', password: 'x' },
          { headers: { 'x-tenant-id': 'acme' } },
        ),
        Code.Unauthenticated,
      );
      expect(err.rawMessage).toBe('The email or password is incorrect.');
      expect(authDomain.loginAccessOnly).toHaveBeenCalledWith(
        'acme',
        { email: 'nobody@example.com', password: 'x' },
        // No X-Forwarded-For: the connection's own peer address.
        '127.0.0.1',
      );
      expect(err.metadata.get('x-request-id')).toBeTruthy();
    });

    it('rejects a login that names no tenant', async () => {
      const err = await expectCode(
        createClient(AuthService, connect(ports.publicPort)).login({
          email: 'a@example.com',
          password: 'x',
        }),
        Code.InvalidArgument,
      );
      expect(err.findDetails(ErrorInfoSchema)[0]?.reason).toBe(
        'TENANT_REQUIRED',
      );
      expect(authDomain.loginAccessOnly).not.toHaveBeenCalled();
    });

    it('rejects an X-Tenant-ID that contradicts the token', async () => {
      const err = await expectCode(
        createClient(UserServiceDesc, connect(ports.publicPort)).getMe(
          {},
          {
            headers: {
              authorization: `Bearer ${token({ tenantId: 'acme' })}`,
              'x-tenant-id': 'globex',
            },
          },
        ),
        Code.PermissionDenied,
      );
      expect(err.findDetails(ErrorInfoSchema)[0]?.reason).toBe(
        'TENANT_MISMATCH',
      );
      expect(userService.findById).not.toHaveBeenCalled();
    });

    it('rejects a revoked token over the wire', async () => {
      await verifier.kv.set(TOKEN_REVOKED_KEY.global('j-revoked'), true, {
        ttlSeconds: 60,
      });
      const err = await expectCode(
        createClient(UserServiceDesc, connect(ports.publicPort)).getMe(
          {},
          {
            headers: {
              authorization: `Bearer ${token({ jti: 'j-revoked' })}`,
            },
          },
        ),
        Code.Unauthenticated,
      );
      expect(err.findDetails(ErrorInfoSchema)[0]?.reason).toBe(
        'AUTH_TOKEN_REVOKED',
      );
    });

    it('maps a domain HttpException to its status code and audits the failure', async () => {
      userService.signUp.mockRejectedValue(
        new ConflictException({
          code: 'USER_ALREADY_EXISTS',
          message: 'A user with this email already exists',
        }),
      );

      const err = await expectCode(
        createClient(UserServiceDesc, grpc(ports.publicPort)).signUp(
          { name: 'A', email: 'a@example.com', password: 'password1' },
          { headers: { traceparent: traceparent(), 'x-tenant-id': 'acme' } },
        ),
        Code.AlreadyExists,
      );

      // The machine code travels as google.rpc.ErrorInfo, not a message prefix.
      expect(err.rawMessage).toBe('A user with this email already exists');
      expect(err.findDetails(ErrorInfoSchema)[0]?.reason).toBe(
        'USER_ALREADY_EXISTS',
      );
      expect(err.metadata.get('trace-id')).toBe(TRACE_ID);
      expect(auditLog.record).toHaveBeenCalledWith({
        action: 'user.sign_up',
        actorUserId: '',
        tenantId: 'acme',
        resource: 'UserRpcController.signUp',
        // Which account was tried, as the logs name it.
        target: hashEmail('a@example.com'),
        transport: 'rpc',
        traceId: TRACE_ID,
        outcome: AUDIT_OUTCOME.ERROR,
        error: 'A user with this email already exists',
        timestamp: expect.any(Date) as unknown,
      });
    });

    it('does not audit handlers without @Audited', async () => {
      await createClient(HealthService, connect(ports.publicPort)).check({});
      expect(auditLog.record).not.toHaveBeenCalled();
    });

    it('audits a successful mutation with the verified actor and tenant', async () => {
      userService.update.mockResolvedValue(mockUser);
      await createClient(UserServiceDesc, connect(ports.publicPort)).update(
        { id: 'user-9', name: 'Bob' },
        {
          headers: {
            authorization: `Bearer ${token({ sub: 'user-9', tenantId: 'acme' })}`,
          },
        },
      );

      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'user.update',
          actorUserId: 'user-9',
          tenantId: 'acme',
          resource: 'UserRpcController.update',
          transport: 'rpc',
          outcome: AUDIT_OUTCOME.SUCCESS,
        }),
      );
    });

    // Reproduces the gap: an entry said that an admin deleted a user, not whom.
    it.each([
      [
        'acted on, though it was refused',
        'user.purge',
        'u-9',
        (admin: ReturnType<typeof adminClient>, headers: HeadersInit) => {
          policy.decide.mockResolvedValue(DENIED);
          return admin
            .purgeUser({ id: 'u-9' }, { headers })
            .catch(() => undefined);
        },
      ],
      [
        'created',
        'user.create',
        'user-1',
        (admin: ReturnType<typeof adminClient>, headers: HeadersInit) => {
          userService.create.mockResolvedValue(mockUser);
          return admin.createUser(
            { name: 'Alice', email: 'a@example.com', password: 'password1' },
            { headers },
          );
        },
      ],
    ])('names the record an admin %s', async (_case, action, target, call) => {
      await call(adminClient(), { authorization: `Bearer ${token({})}` });
      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({ action, target }),
      );
    });

    // Reproduces the mail relay: sign-up took a comma-separated address list
    // and markup in the name, because RPC requests never met a validator.
    it('rejects an invalid request with VALIDATION_FAILED and field violations', async () => {
      const err = await expectCode(
        createClient(UserServiceDesc, connect(ports.publicPort)).signUp(
          {
            name: '<b>Eve</b>',
            email: 'a@example.com, b@example.com',
            password: 'password123',
          },
          { headers: { 'x-tenant-id': 'acme' } },
        ),
        Code.InvalidArgument,
      );
      expect(err.findDetails(ErrorInfoSchema)[0]?.reason).toBe(
        'VALIDATION_FAILED',
      );
      const fields = err
        .findDetails(BadRequestSchema)[0]
        ?.fieldViolations.map((v) => v.field);
      expect(fields).toEqual(expect.arrayContaining(['name', 'email']));
      expect(userService.signUp).not.toHaveBeenCalled();
      expect(userService.create).not.toHaveBeenCalled();
    });

    it('serves each tier on its own listener only', async () => {
      userService.findPage.mockResolvedValue({
        data: [mockUser],
        total: 1,
        next: null,
      });
      const headers = { authorization: `Bearer ${token({})}` };
      const list = (port: number) =>
        createClient(UserAdminService, connect(port)).listUsers(
          {},
          { headers },
        );

      await expect(list(ports.adminPort)).resolves.toMatchObject({
        totalSize: 1,
      });
      await expectCode(list(ports.publicPort), Code.Unimplemented);
      await expectCode(list(ports.internalPort), Code.Unimplemented);
      await expectCode(
        createClient(UserServiceDesc, connect(ports.adminPort)).getMe(
          {},
          { headers },
        ),
        Code.Unimplemented,
      );
      await expectCode(
        createClient(
          UserInternalService,
          grpc(ports.publicPort),
        ).getUserByEmail(
          { email: 'alice@example.com' },
          { headers: { 'x-service-token': SERVICE_TOKEN } },
        ),
        Code.Unimplemented,
      );
      await expectCode(
        createClient(AuthService, grpc(ports.internalPort)).login({
          email: 'a@example.com',
          password: 'x',
        }),
        Code.Unimplemented,
      );
      expect(userService.findPage).toHaveBeenCalledTimes(1);
      expect(userService.findAccountByEmail).not.toHaveBeenCalled();
    });

    it('asks for a token on a protected method, and the policy on the admin listener', async () => {
      const err = await expectCode(
        createClient(UserServiceDesc, connect(ports.publicPort)).getMe({}),
        Code.Unauthenticated,
      );
      expect(err.rawMessage).toBe('Missing authorization token');
      expect(userService.findById).not.toHaveBeenCalled();

      const client = createClient(UserAdminService, connect(ports.adminPort));
      await expectCode(client.listUsers({}), Code.Unauthenticated);
      policy.decide.mockResolvedValue(DENIED);
      await expectCode(
        client.listUsers(
          {},
          { headers: { authorization: `Bearer ${token({})}` } },
        ),
        Code.PermissionDenied,
      );
      expect(userService.findPage).not.toHaveBeenCalled();
    });

    // Reproduces the gap: any signed-in user could list, search and delete the
    // users of a tenant through the public API.
    it('answers UNIMPLEMENTED for the methods retired from the public API', async () => {
      const client = createClient(UserServiceDesc, connect(ports.publicPort));
      const headers = { authorization: `Bearer ${token({})}` };
      await expectCode(client.findAll({}, { headers }), Code.Unimplemented);
      await expectCode(
        client.delete({ id: 'user-2' }, { headers }),
        Code.Unimplemented,
      );
    });

    it('serves the internal tier on the internal listener with a service identity', async () => {
      userService.findAccountByEmail.mockResolvedValue({
        ...mockUser,
        passwordHash: 'hash',
      });
      const client = createClient(
        UserInternalService,
        grpc(ports.internalPort),
      );

      const res = await client.getUserByEmail(
        { email: 'alice@example.com' },
        {
          headers: { 'x-service-token': SERVICE_TOKEN, 'x-tenant-id': 'acme' },
        },
      );
      expect(res.loginCount).toBe(2);
      expect(userService.findAccountByEmail).toHaveBeenCalledWith(
        'acme',
        'alice@example.com',
      );

      await expectCode(
        client.getUserByEmail({ email: 'alice@example.com' }),
        Code.PermissionDenied,
      );
    });

    it('checks the service identity before validating the request', async () => {
      const client = createClient(
        UserInternalService,
        grpc(ports.internalPort),
      );
      const anonymous: Record<string, string>[] = [
        {},
        { 'x-service-token': 'wrong' },
      ];
      for (const headers of anonymous) {
        const err = await expectCode(
          client.getUserByEmail({ email: 'not-an-email' }, { headers }),
          Code.PermissionDenied,
        );
        expect(err.findDetails(BadRequestSchema)).toEqual([]);
        expect(err.rawMessage).not.toMatch(/email/i);
      }

      const err = await expectCode(
        client.getUserByEmail(
          { email: 'not-an-email' },
          { headers: { 'x-service-token': SERVICE_TOKEN } },
        ),
        Code.InvalidArgument,
      );
      expect(err.findDetails(BadRequestSchema)).not.toEqual([]);
      expect(userService.findAccountByEmail).not.toHaveBeenCalled();
    });

    it.each(['publicPort', 'adminPort', 'internalPort'] as const)(
      'serves both health services on the %s',
      async (which) => {
        const port = ports[which];
        const res = await createClient(Health, grpc(port)).check({});
        expect(res.status).toBe(HealthCheckResponse_ServingStatus.SERVING);
        const named = await createClient(Health, grpc(port)).check({
          service: HealthService.typeName,
        });
        expect(named.status).toBe(HealthCheckResponse_ServingStatus.SERVING);
        await expectCode(
          createClient(Health, grpc(port)).check({ service: 'nope.Service' }),
          Code.NotFound,
        );
        expect(
          (await createClient(HealthService, grpc(port)).check({})).status,
        ).toBe('ok');
      },
    );

    const reflect = async (
      port: number,
      requests: reflectionV1.ServerReflectionRequest['messageRequest'][],
    ) => {
      const client = createClient(reflectionV1.ServerReflection, grpc(port));
      const input = () =>
        createAsyncIterable(
          requests.map((messageRequest) => ({ messageRequest })),
        );
      const out: reflectionV1.ServerReflectionResponse[] = [];
      for await (const res of client.serverReflectionInfo(input())) {
        out.push(res);
      }
      return out;
    };

    const listed = (res: reflectionV1.ServerReflectionResponse) =>
      res.messageResponse.case === 'listServicesResponse'
        ? res.messageResponse.value.service.map((s) => s.name)
        : [];

    it('reflects on each listener only the services it serves, in both protocol versions', async () => {
      const list = { case: 'listServices' as const, value: '' };
      const [res] = await reflect(ports.publicPort, [list]);
      const names = listed(res);
      expect(names).toEqual(
        expect.arrayContaining([
          AuthService.typeName,
          UserServiceDesc.typeName,
          HealthService.typeName,
          Health.typeName,
          reflectionV1.ServerReflection.typeName,
          reflectionV1alpha.ServerReflection.typeName,
        ]),
      );
      expect(names).not.toContain(UserInternalService.typeName);

      const [missing] = await reflect(ports.publicPort, [
        { case: 'fileContainingSymbol', value: UserInternalService.typeName },
      ]);
      expect(missing.messageResponse.case).toBe('errorResponse');

      const [internal] = await reflect(ports.internalPort, [list]);
      expect(listed(internal)).toContain(UserInternalService.typeName);
      expect(listed(internal)).not.toContain(UserServiceDesc.typeName);

      const v1alpha = createClient(
        reflectionV1alpha.ServerReflection,
        grpc(ports.publicPort),
      );
      const input = createAsyncIterable([{ messageRequest: list }]);
      for await (const reply of v1alpha.serverReflectionInfo(input)) {
        expect(reply.messageResponse.case).toBe('listServicesResponse');
      }
    });

    it('returns descriptors for symbols, methods and file names', async () => {
      const responses = await reflect(ports.publicPort, [
        { case: 'fileContainingSymbol', value: UserServiceDesc.typeName },
        {
          case: 'fileContainingSymbol',
          value: `${UserServiceDesc.typeName}.FindAll`,
        },
        { case: 'fileContainingSymbol', value: 'tropis.user.v1.UserResponse' },
        { case: 'fileByFilename', value: 'auth/v1/auth.proto' },
        { case: 'fileByFilename', value: 'nope.proto' },
      ]);

      const fileNames = responses.map((r) =>
        r.messageResponse.case === 'fileDescriptorResponse'
          ? r.messageResponse.value.fileDescriptorProto.map(
              (b) => fromBinary(FileDescriptorProtoSchema, b).name,
            )
          : r.messageResponse.case,
      );
      // The file and every import it needs, transitively, so a client can
      // resolve the types (the annotations and the
      // request rules bring theirs).
      const imports = [
        'buf/validate/validate.proto',
        'google/protobuf/descriptor.proto',
        'google/protobuf/duration.proto',
        'google/protobuf/field_mask.proto',
        'google/protobuf/timestamp.proto',
      ];
      const userFiles = [
        'user/v1/user.proto',
        ...imports,
        'google/api/annotations.proto',
        'google/api/http.proto',
      ].sort();
      const inAnyOrder = fileNames.map((f) =>
        Array.isArray(f) ? f.sort() : f,
      );
      expect(inAnyOrder).toEqual([
        userFiles,
        userFiles,
        userFiles,
        ['auth/v1/auth.proto', ...imports].sort(),
        'errorResponse',
      ]);
    });

    describe('CORS', () => {
      const preflight = (origin: string) =>
        fetch(`${url(ports.publicPort)}/${HealthService.typeName}/Check`, {
          method: 'OPTIONS',
          headers: {
            origin,
            'access-control-request-method': 'POST',
            'access-control-request-headers': 'authorization,content-type',
          },
        });

      it('answers a preflight from an allowed origin, and grants another nothing', async () => {
        const res = await preflight(ALLOWED_ORIGIN);
        expect(res.status).toBe(204);
        expect(res.headers.get('access-control-allow-origin')).toBe(
          ALLOWED_ORIGIN,
        );
        const allowHeaders = (
          res.headers.get('access-control-allow-headers') ?? ''
        ).toLowerCase();
        for (const header of [
          'authorization',
          'connect-protocol-version',
          'x-grpc-web',
          'traceparent',
          'tracestate',
        ]) {
          expect(allowHeaders).toContain(header);
        }

        const other = await preflight('https://evil.example');
        expect(other.headers.get('access-control-allow-origin')).toBeNull();
      });

      it('exposes the protocol headers on the actual response', async () => {
        const res = await fetch(
          `${url(ports.publicPort)}/${HealthService.typeName}/Check`,
          {
            method: 'POST',
            headers: {
              origin: ALLOWED_ORIGIN,
              'content-type': 'application/json',
            },
            body: '{}',
          },
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('access-control-allow-origin')).toBe(
          ALLOWED_ORIGIN,
        );
        const exposed = (
          res.headers.get('access-control-expose-headers') ?? ''
        ).toLowerCase();
        expect(exposed).toContain('grpc-status');
        expect(exposed).toContain('trace-id');
      });
    });

    it('reports NOT_SERVING once it starts draining', async () => {
      const client = createClient(Health, grpc(ports.publicPort));
      const watch = client.watch({})[Symbol.asyncIterator]();
      const nextStatus = async () => {
        const result = await watch.next();
        return result.done ? undefined : result.value.status;
      };
      expect(await nextStatus()).toBe(
        HealthCheckResponse_ServingStatus.SERVING,
      );
      const stopping = server.stop();
      expect(await nextStatus()).toBe(
        HealthCheckResponse_ServingStatus.NOT_SERVING,
      );
      await stopping;
    });
  });

  // What .github/scripts/smoke.sh asks a deployed environment.
  it('answers the standard health check to plain JSON over HTTP', async () => {
    await start(false);
    const res = await fetch(
      `http://127.0.0.1:${ports.publicPort}/grpc.health.v1.Health/Check`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
    );
    expect(await res.json()).toEqual({ status: 'SERVING' });
  });

  describe('human check', () => {
    beforeEach(() => start(false));
    const signUp = (token?: string) =>
      createClient(UserServiceDesc, connect(ports.publicPort)).signUp(
        { name: 'Alice', email: 'alice@example.com', password: 'password123' },
        {
          headers: {
            'x-tenant-id': 'acme',
            ...(token && { 'x-human-check': token }),
          },
        },
      );

    it('refuses a sign-up without proof of a person, before it reaches the handler', async () => {
      humanCheck.verify.mockResolvedValue(false);

      const err = await expectCode(signUp('forged'), Code.PermissionDenied);

      expect(err.findDetails(ErrorInfoSchema)[0]).toMatchObject({
        reason: 'HUMAN_CHECK_REQUIRED',
      });
      expect(humanCheck.verify).toHaveBeenCalledWith({
        token: 'forged',
        action: 'sign_up',
        clientIp: expect.any(String) as unknown,
      });
      expect(userService.signUp).not.toHaveBeenCalled();
    });

    it('lets a sign-up through when the verifier cannot be reached', async () => {
      humanCheck.verify.mockRejectedValue(new Error('timeout'));
      userService.signUp.mockResolvedValue(mockUser);

      await expect(signUp()).resolves.toMatchObject({ id: mockUser.id });
    });

    it('asks nothing of a method that is not marked', async () => {
      authDomain.loginAccessOnly.mockResolvedValue('access-token');
      await createClient(AuthService, connect(ports.publicPort)).login(
        { email: 'a@example.com', password: 'x' },
        { headers: { 'x-tenant-id': 'acme' } },
      );
      expect(humanCheck.verify).not.toHaveBeenCalled();
    });
  });

  it('refuses an app that is too old, before it reaches the handler', async () => {
    await start(false, { MIN_CLIENT_VERSIONS: 'ios@1.2.0' });
    authDomain.loginAccessOnly.mockResolvedValue('access-token');
    const login = (version: string) =>
      createClient(AuthService, connect(ports.publicPort)).login(
        { email: 'a@example.com', password: 'x' },
        {
          headers: {
            'x-tenant-id': 'acme',
            'x-tropis-client-version': version,
          },
        },
      );

    const err = await expectCode(login('ios@1.1.9'), Code.FailedPrecondition);
    expect(err.findDetails(ErrorInfoSchema)[0]).toMatchObject({
      reason: 'CLIENT_TOO_OLD',
    });
    expect(authDomain.loginAccessOnly).not.toHaveBeenCalled();

    await expect(login('ios@1.2.0')).resolves.toBeDefined();
  });

  describe('rate limits and limits', () => {
    beforeEach(() =>
      start(false, { RATE_LIMIT_DEFAULT: 3, RATE_LIMIT_AUTH: 2 }),
    );

    const login = (headers: Record<string, string> = {}) =>
      createClient(AuthService, connect(ports.publicPort)).login(
        { email: 'a@example.com', password: 'x' },
        { headers: { 'x-tenant-id': 'acme', ...headers } },
      );

    it('limits Login with the HTTP `auth` limit per client address', async () => {
      authDomain.loginAccessOnly.mockResolvedValue('access-token');
      await login();
      await login();
      const err = await expectCode(login(), Code.ResourceExhausted);
      expect(err.findDetails(ErrorInfoSchema)[0]).toMatchObject({
        reason: 'RATE_LIMITED',
        metadata: {
          retryAfterSeconds: expect.stringMatching(/^\d+$/) as unknown,
        },
      });
      expect(authDomain.loginAccessOnly).toHaveBeenCalledTimes(2);
      // Another client address has its own budget.
      await expect(
        login({ 'x-forwarded-for': '203.0.113.9' }),
      ).resolves.toMatchObject({ accessToken: 'access-token' });
    });

    it("holds one tenant's users together to its quota, and no other tenant", async () => {
      await server.stop();
      await moduleRef.close();
      await start(false, { RATE_LIMIT_TENANT: 2 });
      userService.findById.mockResolvedValue(mockUser);
      const client = createClient(UserServiceDesc, connect(ports.publicPort));
      const me = (tenantId: string, sub: string) =>
        client.getMe(
          {},
          {
            headers: { authorization: `Bearer ${token({ tenantId, sub })}` },
          },
        );
      await me('acme', 'u-1');
      await me('acme', 'u-2');

      await expectCode(me('acme', 'u-3'), Code.ResourceExhausted);
      await expect(me('globex', 'u-1')).resolves.toBeDefined();
    });

    it('counts an authenticated caller per user across addresses', async () => {
      userService.findById.mockResolvedValue(mockUser);
      const client = createClient(UserServiceDesc, connect(ports.publicPort));
      const bearer = `Bearer ${token({ tenantId: 'acme' })}`;
      for (const hop of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
        await client.getMe(
          {},
          { headers: { authorization: bearer, 'x-forwarded-for': hop } },
        );
      }
      await expectCode(
        client.getMe(
          {},
          {
            headers: {
              authorization: bearer,
              'x-forwarded-for': '198.51.100.4',
            },
          },
        ),
        Code.ResourceExhausted,
      );
    });

    // Reproduces the gap: the limit ran after authentication, so a client
    // replaying a revoked or stolen token cost the token's store reads
    // (revocation, member, tenant) on every call, even once over its limit.
    it('refuses a client over its address limit before verifying its token', async () => {
      userService.findById.mockResolvedValue(mockUser);
      const client = createClient(UserServiceDesc, connect(ports.publicPort));
      const headers = {
        authorization: `Bearer ${token({ tenantId: 'acme' })}`,
        'x-forwarded-for': '198.51.100.7',
      };
      for (let i = 0; i < 3; i++) await client.getMe({}, { headers });
      const reads = verifier.members.findMember.mock.calls.length;

      await expectCode(client.getMe({}, { headers }), Code.ResourceExhausted);

      expect(verifier.members.findMember).toHaveBeenCalledTimes(reads);
    });

    it('never limits health checks', async () => {
      const client = createClient(Health, grpc(ports.publicPort));
      for (let i = 0; i < 5; i++) {
        const res = await client.check({});
        expect(res.status).toBe(HealthCheckResponse_ServingStatus.SERVING);
      }
    });

    it('lets calls through when the rate limit store is down', async () => {
      jest.spyOn(rateLimit, 'hit').mockRejectedValue(new Error('redis down'));
      authDomain.loginAccessOnly.mockResolvedValue('access-token');
      for (let i = 0; i < 3; i++) {
        await expect(login()).resolves.toMatchObject({
          accessToken: 'access-token',
        });
      }
    });

    it('refuses a request message larger than 1 MiB', async () => {
      await expectCode(
        createClient(UserServiceDesc, connect(ports.publicPort)).signUp({
          name: 'x'.repeat(1024 * 1024 + 1),
          email: 'big@example.com',
          password: 'Password1!',
        }),
        Code.ResourceExhausted,
      );
      expect(userService.signUp).not.toHaveBeenCalled();
    });
  });

  describe('internal callers held to their tenants and methods', () => {
    const BILLING = 'b'.repeat(32);
    const REPORTS = 'r'.repeat(32);
    const MAILER = 'm'.repeat(32);
    const LOOKUP = 'tropis.user.internal.v1.UserInternalService/GetUserByEmail';
    beforeEach(() =>
      start(false, {
        SERVICE_CALLER_TOKENS: JSON.stringify({
          billing: { token: BILLING, tenants: ['acme'], methods: [LOOKUP] },
          reports: { token: REPORTS, tenants: '*', methods: [LOOKUP] },
          mailer: { token: MAILER, tenants: ['acme'], methods: ['a.B/C'] },
        }),
      }),
    );
    const lookUp = (token: string, tenant: string, user?: string) =>
      createClient(
        UserInternalService,
        grpc(ports.internalPort),
      ).getUserByEmail(
        { email: 'alice@example.com' },
        {
          headers: {
            'x-service-token': token,
            'x-tenant-id': tenant,
            ...(user && { authorization: `Bearer ${user}` }),
          },
        },
      );

    // Reproduces the gap: the caller picked the tenant with X-Tenant-ID, so
    // one leaked service token read the users of every tenant.
    it("refuses a tenant outside the caller's list before the handler runs", async () => {
      await expectCode(lookUp(BILLING, 'globex'), Code.PermissionDenied);
      expect(userService.findAccountByEmail).not.toHaveBeenCalled();
    });

    it("refuses a method outside the caller's list", async () => {
      await expectCode(lookUp(MAILER, 'acme'), Code.PermissionDenied);
      expect(userService.findAccountByEmail).not.toHaveBeenCalled();
    });

    it('audits the calling service and the user it forwards a token of', async () => {
      userService.findAccountByEmail.mockResolvedValue(mockUser);
      await lookUp(BILLING, 'acme');
      await lookUp(BILLING, 'acme', token({ tenantId: 'acme', sub: 'u-7' }));
      const entries = auditLog.record.mock.calls.map(
        ([e]: [{ caller: string; actorUserId: string }]) => [
          e.caller,
          e.actorUserId,
        ],
      );
      expect(entries).toEqual([
        ['billing', ''],
        ['billing', 'u-7'],
      ]);
    });

    // Reproduces the gap: a forwarded token that did not verify was ignored,
    // and the call ran as the service alone.
    it('refuses a forwarded user token that does not verify', async () => {
      await expectCode(
        lookUp(BILLING, 'acme', 'not-a-token'),
        Code.Unauthenticated,
      );
      expect(userService.findAccountByEmail).not.toHaveBeenCalled();
    });

    it('serves the caller\'s own tenant, and any tenant to a "*" caller', async () => {
      userService.findAccountByEmail.mockResolvedValue({
        ...mockUser,
        passwordHash: 'hash',
      });
      await lookUp(BILLING, 'acme');
      await lookUp(REPORTS, 'globex');
      expect(userService.findAccountByEmail.mock.calls).toEqual([
        ['acme', 'alice@example.com'],
        ['globex', 'alice@example.com'],
      ]);
    });
  });

  describe('internal tier in production', () => {
    afterEach(() => jest.restoreAllMocks());

    it('refuses to open with only the shared SERVICE_TOKEN, which no tenant list holds', async () => {
      await expect(start(false, { NODE_ENV: 'production' })).rejects.toThrow(
        /SERVICE_CALLER_TOKENS with each caller's tenants and methods/,
      );
    });

    it('opens with it on a dev cluster that opts in', async () => {
      await start(false, { NODE_ENV: 'production', ALLOW_DEV_SECRETS: true });
      expect(ports.internalPort).toBeGreaterThan(0);
    });
  });

  describe('without reflection', () => {
    beforeEach(() => start(false));

    it('does not serve the reflection service', async () => {
      const client = createClient(
        reflectionV1.ServerReflection,
        grpc(ports.publicPort),
      );
      const input = () =>
        createAsyncIterable([
          { messageRequest: { case: 'listServices' as const, value: '' } },
        ]);
      await expectCode(
        (async () => {
          const responses = client
            .serverReflectionInfo(input())
            [Symbol.asyncIterator]();
          while (!(await responses.next()).done) {
            // drain
          }
        })(),
        Code.Unimplemented,
      );
    });
  });
});
