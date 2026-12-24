import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Server } from 'node:http';
import {
  Module,
  ValidationPipe,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthController } from '../../../foundation/auth/controllers/auth.controller';
import { AuthService } from '../../../foundation/auth/services/auth.service';
import { OAuthService } from '../../../foundation/auth/services/oauth.service';
import { HealthController } from '../../../foundation/health/controllers/health.controller';
import { HealthProbesService } from '../../../foundation/health/services/health-probes.service';
import { UserController } from '../../../foundation/user/controllers/user.controller';
import { UserAvatarService } from '../../../foundation/user/services/user-avatar.service';
import { TOKEN_VERIFIER } from '../../../kernel/auth/token-verifier.port';
import { validationExceptionFactory } from '../../../kernel/errors';
import { toTenantId } from '../../../kernel/keyspace';
import { TenantContext } from '../../../kernel/tenant/tenant.context';
import { GlobalExceptionFilter } from '../../../transport/http/filters/http-exception.filter';
import { ClientVersionMiddleware } from '../../../transport/http/middleware/client-version.middleware';

type Answer = { status: number; body?: Record<string, unknown> };

/** The samples the SDK's own test reads (packages/sdk rest-contract.test.ts). */
const CONTRACT = JSON.parse(
  readFileSync(
    join(__dirname, '../../../../../../testdata/rest/contract.json'),
    'utf8',
  ),
) as Record<string, Answer>;

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';

const config = {
  provide: ConfigService,
  useValue: {
    get: (key: string) =>
      key === 'MIN_CLIENT_VERSIONS' ? 'ios@1.2.0' : 'test',
  },
};

@Module({ providers: [config] })
class EdgeModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(ClientVersionMiddleware).forRoutes('*path');
  }
}

describe('REST answers match the shared contract', () => {
  let app: INestApplication;
  const probes = { report: jest.fn() };

  beforeAll(async () => {
    const avatar = CONTRACT.avatarUploaded.body;
    const moduleRef = await Test.createTestingModule({
      imports: [EdgeModule],
      controllers: [AuthController, HealthController, UserController],
      providers: [
        {
          provide: AuthService,
          useValue: {
            login: () =>
              Promise.resolve({
                accessToken: 'access-1',
                refreshToken: 'refresh-1',
              }),
          },
        },
        { provide: OAuthService, useValue: {} },
        { provide: HealthProbesService, useValue: probes },
        {
          provide: UserAvatarService,
          useValue: { upload: () => Promise.resolve(avatar) },
        },
        { provide: TOKEN_VERIFIER, useValue: {} },
        config,
        {
          provide: TenantContext,
          useValue: { tenant: toTenantId('acme') },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new GlobalExceptionFilter());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        exceptionFactory: validationExceptionFactory,
      }),
    );
    await app.init();
  });
  afterAll(() => app.close());

  const http = () => request(app.getHttpServer() as Server);
  const login = (headers: Record<string, string>, email = 'a@example.com') =>
    http()
      .post('/api/auth/login')
      .set({ traceparent: `00-${TRACE_ID}-00f067aa0ba902b7-01`, ...headers })
      .send({ email, password: 'password1' });

  const expectAnswer = (res: request.Response, name: string) =>
    expect({
      status: res.status,
      ...(res.status === 204 ? {} : { body: res.body as unknown }),
    }).toEqual(CONTRACT[name]);

  it('login in a browser: the refresh token stays out of the body', async () => {
    expectAnswer(await login({ 'x-tropis-client': '1' }), 'loginWeb');
  });

  it('login in a native shell', async () => {
    expectAnswer(
      await login({
        'x-tropis-client': 'native',
        origin: 'capacitor://localhost',
      }),
      'loginNative',
    );
  });

  it('a problem document, with the fields at fault', async () => {
    expectAnswer(await login({}, 'nope'), 'loginInvalid');
  });

  it('an app that is too old, and one that is not', async () => {
    const from = (version: string) =>
      login({ 'x-tropis-client': '1', 'x-tropis-client-version': version });
    expectAnswer(await from('ios@1.1.9'), 'clientTooOld');
    expectAnswer(await from('ios@1.2.0'), 'loginWeb');
  });

  it('refresh with no session', async () => {
    const res = await http()
      .post('/api/auth/refresh')
      .set({ 'x-tropis-client': '1', origin: 'http://localhost:5173' });
    expectAnswer(res, 'refreshWithoutSession');
  });

  it('avatar upload', async () => {
    const res = await http()
      .post('/api/users/u1/avatar')
      .attach('file', Buffer.from('png'), {
        filename: 'a.png',
        contentType: 'image/png',
      });
    expectAnswer(res, 'avatarUploaded');
  });

  it('health, up and down', async () => {
    probes.report.mockResolvedValueOnce({ status: 'ok' });
    expectAnswer(await http().get('/api/health'), 'healthOk');

    probes.report.mockResolvedValueOnce({ status: 'error' });
    const down = await http()
      .get('/api/health')
      .set('traceparent', `00-${TRACE_ID}-00f067aa0ba902b7-01`);
    expectAnswer(down, 'healthDown');
  });
});
