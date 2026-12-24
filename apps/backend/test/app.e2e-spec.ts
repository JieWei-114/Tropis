import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect';
import { createGrpcTransport } from '@connectrpc/connect-node';
import { randomUUID } from 'crypto';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import { AllModule } from '../src/roles/all/all.module';
import { validationExceptionFactory } from '../src/kernel/errors';
import { RpcServer } from '../src/transport/rpc/rpc-server.service';
import { OpsServer } from '../src/foundation/health/ops-server';
import { AuthService } from '../src/gen/auth/v1/auth_pb';
import { ApiKeyAdminService } from '../src/gen/apikey/admin/v1/api_key_admin_pb';
import { OpsAdminService } from '../src/gen/ops/admin/v1/ops_admin_pb';
import { UserAdminService } from '../src/gen/user/admin/v1/user_admin_pb';
import { UserService } from '../src/gen/user/v1/user_pb';
import { Health } from '../src/gen/grpc/health/v1/health_pb';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../src/kernel/tenant/tenant-directory.port';
import { toTenantId } from '../src/kernel/keyspace';
import {
  buildCanonicalString,
  computeSignature,
} from '../src/infrastructure/crypto/signature.canonical';

// E2E tests boot the whole AllModule against real infrastructure, so every
// capability the backend connects to must be running: `make up`, then
// `pnpm test:e2e`. `make test-e2e` does both.
//
// jest-e2e.json sets forceExit: when bootstrap fails part-way (infrastructure
// down), the drivers created before the failure keep reconnecting and Nest
// does not close a module that never finished initialising, so nothing the
// test holds can stop them. A successful run closes everything in afterAll.

const TENANT = 'e2e';
const tenantHeaders = { 'x-tenant-id': TENANT };

describe('Application (e2e)', () => {
  let app: INestApplication<App>;
  let rpc: RpcServer;
  let ops: string;
  let auth: Client<typeof AuthService>;
  let users: Client<typeof UserService>;
  let usersAdmin: Client<typeof UserAdminService>;
  let opsAdmin: Client<typeof OpsAdminService>;
  let onPublic: Client<typeof UserAdminService>;
  let health: Client<typeof Health>;
  let apiKeys: Client<typeof ApiKeyAdminService>;
  let adminToken: string;
  // Kept outside beforeAll: if setup times out while the module is still
  // connecting, afterAll can still close it, so no connection or timer
  // outlives the run and keeps Jest from exiting.
  let compiling: Promise<TestingModule> | undefined;

  beforeAll(async () => {
    compiling = Test.createTestingModule({
      imports: [AllModule],
    }).compile();
    const moduleFixture = await compiling;

    // The signature covers the raw bytes (http.surface.ts keeps them too).
    app = moduleFixture.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: validationExceptionFactory,
      }),
    );
    await app.init();

    // The RPC listeners are what the gRPC cases exercise, so start them here
    // on ephemeral ports rather than relying on a separately running backend.
    const opsPort = await app.get(OpsServer).listen(0, '127.0.0.1');
    ops = `http://127.0.0.1:${opsPort}`;

    rpc = app.get(RpcServer);
    const { publicPort, adminPort } = await rpc.start({
      publicPort: 0,
      adminPort: 0,
      internalPort: 0,
      host: '127.0.0.1',
      reflection: false,
      corsOrigins: [],
      maxInFlight: 256,
    });
    const transport = createGrpcTransport({
      baseUrl: `http://127.0.0.1:${publicPort}`,
    });
    auth = createClient(AuthService, transport);
    users = createClient(UserService, transport);
    health = createClient(Health, transport);
    onPublic = createClient(UserAdminService, transport);
    const adminTransport = createGrpcTransport({
      baseUrl: `http://127.0.0.1:${adminPort}`,
    });
    usersAdmin = createClient(UserAdminService, adminTransport);
    opsAdmin = createClient(OpsAdminService, adminTransport);
    apiKeys = createClient(ApiKeyAdminService, adminTransport);

    // Sign-up and login need a registered, active tenant open to self
    // sign-up; the admin tier needs a role, and the token verifier
    // reads roles from the member record, so register a real user, grant
    // admin, and log in.
    // A local database may still have it from the last run.
    const tenants = app.get<TenantDirectory>(TENANT_DIRECTORY);
    if (!(await tenants.find(toTenantId(TENANT)))) {
      await tenants.create({
        id: toTenantId(TENANT),
        name: 'E2E',
        selfSignup: true,
      });
    }
    const email = `e2e-admin-${randomUUID()}@example.com`;
    const password = 'Password123!';
    const { id } = await users.signUp(
      { name: 'E2E Admin', email, password },
      { headers: tenantHeaders },
    );
    await app
      .get<Connection>(getConnectionToken())
      .collection('users')
      .updateOne(
        { _id: new Types.ObjectId(id), tenantId: TENANT },
        { $addToSet: { roles: 'admin' } },
      );
    const login = await auth.login(
      { email, password },
      { headers: tenantHeaders },
    );
    adminToken = login.accessToken;
  });

  afterAll(async () => {
    await rpc?.stop();
    if (app) {
      await app.close();
      return;
    }
    const moduleFixture = await compiling?.catch(() => undefined);
    await moduleFixture?.close();
  });

  const codeOf = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (err: unknown) => (err instanceof ConnectError ? err.code : err),
    );

  // ── HTTP ─────────────────────────────────────────────────────────────────

  describe('GET /api/health', () => {
    it('returns a health status object', async () => {
      const res = await request(app.getHttpServer()).get('/api/health');
      expect([200, 503]).toContain(res.status);
      expect(res.body).toHaveProperty('status');
    });
  });

  describe('GET /api/metrics', () => {
    it('is not served on the public HTTP port', async () => {
      const res = await request(app.getHttpServer()).get('/api/metrics');
      expect(res.status).toBe(404);
    });
  });

  // ── Ops port ─────────────────────────────────────────────────────────────

  describe('ops port', () => {
    it('answers /livez', async () => {
      const res = await fetch(`${ops}/livez`);
      expect(res.status).toBe(200);
    });

    it('reports readiness on /readyz', async () => {
      const res = await fetch(`${ops}/readyz`);
      expect([200, 503]).toContain(res.status);
      expect(await res.json()).toHaveProperty('status');
    });

    it('serves Prometheus text metrics on /metrics', async () => {
      const res = await fetch(`${ops}/metrics`);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('nodejs_version_info');
    });
  });

  // ── RPC (gRPC protocol) ──────────────────────────────────────────────────

  describe('grpc.health.v1.Health/Check', () => {
    it('reports SERVING', async () => {
      const res = await health.check({});
      expect(res.status).toBe(1);
    });
  });

  describe('AuthService/Login', () => {
    it('returns UNAUTHENTICATED on wrong credentials', async () => {
      expect(
        await codeOf(
          auth.login(
            { email: 'nobody@example.com', password: 'wrongpass' },
            { headers: tenantHeaders },
          ),
        ),
      ).toBe(Code.Unauthenticated);
    });

    it('returns UNAUTHENTICATED on an empty request', async () => {
      expect(
        await codeOf(
          auth.login({ email: '', password: '' }, { headers: tenantHeaders }),
        ),
      ).toBe(Code.Unauthenticated);
    });

    it('returns INVALID_ARGUMENT without a tenant', async () => {
      expect(
        await codeOf(
          auth.login({ email: 'nobody@example.com', password: 'wrongpass' }),
        ),
      ).toBe(Code.InvalidArgument);
    });
  });

  describe('UserService/SignUp', () => {
    it('refuses self sign-up in a tenant that is not registered', async () => {
      expect(
        await codeOf(
          users.signUp(
            {
              name: 'Intruder',
              email: `intruder-${randomUUID()}@example.com`,
              password: 'Password123!',
            },
            { headers: { 'x-tenant-id': `unregistered-${randomUUID()}` } },
          ),
        ),
      ).toBe(Code.PermissionDenied);
    });
  });

  describe('the admin tier', () => {
    const admin = () => ({
      headers: { authorization: `Bearer ${adminToken}` },
    });

    it('is not on the public listener, whoever asks', async () => {
      expect(await codeOf(onPublic.listUsers({}, admin()))).toBe(
        Code.Unimplemented,
      );
      expect(await codeOf(users.findAll({}, admin()))).toBe(Code.Unimplemented);
    });

    it('rejects a call without a token', async () => {
      expect(await codeOf(usersAdmin.listUsers({}))).toBe(Code.Unauthenticated);
    });

    it('lists the users of the tenant for an admin', async () => {
      const res = await usersAdmin.listUsers({ pageSize: 10 }, admin());
      expect(res.users.length).toBeGreaterThan(0);
      expect(res.totalSize).toBeGreaterThan(0);
    });

    // An admin rules one tenant; dead work belongs to all of them.
    it('shows an admin the stack but no dead work', async () => {
      const stack = await opsAdmin.getStack({}, admin());
      expect(stack.capabilities.map((c) => c.name)).toContain('documents');
      expect(await codeOf(opsAdmin.listDeadOutbox({}, admin()))).toBe(
        Code.PermissionDenied,
      );
    });
  });

  // ── Partner API keys ─────────────────────────────────────────────────────

  describe('ApiKeyAdminService and POST /api/v1/track/secure', () => {
    const PATH = '/api/v1/track/secure';
    const admin = () => ({
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const signed = (keyId: string, secret: string) => {
      const body = JSON.stringify({
        events: [
          {
            eventId: randomUUID(),
            eventName: 'e2e_signed',
            anonymousId: 'partner',
            sessionId: 'partner',
            page: '/partner',
            timestamp: Date.now(),
          },
        ],
      });
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const nonce = randomUUID();
      const headers = {
        'content-type': 'application/json',
        'x-api-key': keyId,
        'x-timestamp': timestamp,
        'x-nonce': nonce,
        'x-signature': computeSignature(
          secret,
          buildCanonicalString(
            'POST',
            PATH,
            timestamp,
            nonce,
            Buffer.from(body),
          ),
        ),
      };
      return () =>
        request(app.getHttpServer()).post(PATH).set(headers).send(body);
    };

    it('lets a partner in with a new key, once per request, until it is revoked', async () => {
      const { key, secret } = await apiKeys.createApiKey(
        { name: 'E2E partner', scopes: ['tracking:write'] },
        admin(),
      );
      const send = signed(key!.id, secret);
      await send().expect(202);
      const replayed = await send().expect(401);
      expect(replayed.body).toMatchObject({ code: 'NONCE_REUSED' });

      await apiKeys.revokeApiKey({ id: key!.id }, admin());
      const refused = await signed(key!.id, secret)().expect(401);
      expect(refused.body).toMatchObject({ code: 'API_KEY_INACTIVE' });
      const { keys } = await apiKeys.listApiKeys({}, admin());
      expect(keys.find((k) => k.id === key!.id)?.status).toBe('revoked');
    });

    it('is for admins only', async () => {
      const email = `e2e-member-${randomUUID()}@example.com`;
      const password = 'Password123!';
      await users.signUp(
        { name: 'E2E Member', email, password },
        { headers: tenantHeaders },
      );
      const { accessToken } = await auth.login(
        { email, password },
        { headers: tenantHeaders },
      );
      expect(
        await codeOf(
          apiKeys.createApiKey(
            { name: 'x', scopes: ['tracking:write'] },
            { headers: { authorization: `Bearer ${accessToken}` } },
          ),
        ),
      ).toBe(Code.PermissionDenied);
      expect(await codeOf(apiKeys.listApiKeys({}))).toBe(Code.Unauthenticated);
    });
  });
});
