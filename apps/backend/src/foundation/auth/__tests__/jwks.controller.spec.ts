import type { Server } from 'http';
import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { API_PREFIX, JWKS_PATH } from '../../../config/http.constants';
import { TOKEN_KEYS } from '../../../infrastructure/crypto/token.port';
import { TOKEN_VERIFIER } from '../../../kernel/auth/token-verifier.port';
import { JwksController } from '../controllers/jwks.controller';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { TEST_JWT_KEY, testTokenKeys } from './token-fixtures';

describe('GET /.well-known/jwks.json', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [JwksController],
      providers: [
        { provide: TOKEN_KEYS, useFactory: testTokenKeys },
        { provide: TOKEN_VERIFIER, useValue: { verify: jest.fn() } },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix(API_PREFIX, { exclude: [JWKS_PATH] });
    await app.init();
  });

  afterAll(() => app.close());

  it('serves the public keys to anyone, cacheable, outside the API prefix', async () => {
    const res = await request(app.getHttpServer() as Server)
      .get('/.well-known/jwks.json')
      .expect(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.body).toEqual({
      keys: [
        {
          kty: 'OKP',
          crv: 'Ed25519',
          use: 'sig',
          alg: 'EdDSA',
          x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo',
          kid: 'kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k',
        },
      ],
    });
    expect(JSON.stringify(res.body)).not.toContain(TEST_JWT_KEY);
  });
});
