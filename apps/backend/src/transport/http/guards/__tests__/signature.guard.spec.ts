import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'crypto';
import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../../../kernel/errors/app-error';
import { ERROR_CODES } from '@tropis/contracts-errors';
import {
  SignatureGuard,
  buildCanonicalString,
  computeSignature,
} from '../signature.guard';
import { InMemoryDedupAdapter } from '../../../../infrastructure/dedup/__tests__/in-memory-dedup.adapter';
import { InMemoryRateLimitAdapter } from '../../../../infrastructure/ratelimit/__tests__/in-memory-ratelimit.adapter';
import { LocalRequestSignatures } from '../../../../infrastructure/crypto/adapters/local/local-request-signatures.adapter';
import type { ApiKeyRecord } from '../../../../kernel/auth/api-key-directory.port';
import { toTenantId } from '../../../../kernel/keyspace';
import { RequireSignature } from '../../decorators/require-signature.decorator';
import { SIGNATURE_NONCE_KEY } from '../signature.constants';

/**
 * The request-signing test vector every implementation's tests read
 * (testdata/signing/vector.json): one copy, so the guard, the SDK signer,
 * the adapters and the Rust service cannot drift apart.
 */
const SHARED = JSON.parse(
  readFileSync(
    join(__dirname, '../../../../../../../testdata/signing/vector.json'),
    'utf8',
  ),
) as {
  method: string;
  path: string;
  timestamp: number;
  nonce: string;
  body: string;
  keyId: string;
  secret: string;
  expectedSignature: string;
};
const VECTOR = { ...SHARED, timestamp: String(SHARED.timestamp) };

const KEY_TENANT = toTenantId('acme');
const SEAL_KEY = Buffer.alloc(32, 2).toString('base64url');

class Routes {
  @RequireSignature('tracking:write')
  signed() {}
  unscoped() {}
}

type MockRequest = Record<string, unknown> & {
  tenantId?: string;
  tenantError?: unknown;
};

function mockContext(
  overrides: {
    headers?: Record<string, string>;
    rawBody?: Buffer;
    method?: string;
    url?: string;
  },
  request: MockRequest = {},
  route: keyof Routes = 'signed',
): ExecutionContext {
  Object.assign(request, {
    method: overrides.method ?? VECTOR.method,
    originalUrl: overrides.url ?? VECTOR.path,
    url: overrides.url ?? VECTOR.path,
    headers: overrides.headers ?? {},
    rawBody: overrides.rawBody ?? Buffer.from(VECTOR.body),
    query: {},
  });
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => Routes.prototype[route],
    getClass: () => Routes,
  } as unknown as ExecutionContext;
}

/** What the registry issued to the partner of this test. */
let partnerSecret: string;

function signedHeaders(
  overrides: Partial<Record<string, string>> = {},
): Record<string, string> {
  const timestamp =
    overrides['x-timestamp'] ?? String(Math.floor(Date.now() / 1000));
  const nonce = overrides['x-nonce'] ?? VECTOR.nonce;
  const canonical = buildCanonicalString(
    VECTOR.method,
    VECTOR.path,
    timestamp,
    nonce,
    VECTOR.body,
  );
  return {
    'x-api-key': overrides['x-api-key'] ?? VECTOR.keyId,
    'x-timestamp': timestamp,
    'x-nonce': nonce,
    'x-signature':
      overrides['x-signature'] ?? computeSignature(partnerSecret, canonical),
  };
}

describe('SignatureGuard', () => {
  let guard: SignatureGuard;
  let dedup: InMemoryDedupAdapter;
  let tenants: { find: jest.Mock };
  let key: ApiKeyRecord;
  let directory: { find: jest.Mock; recordUse: jest.Mock };

  beforeEach(async () => {
    const signatures = new LocalRequestSignatures(SEAL_KEY);
    const issued = await signatures.issueSecret(KEY_TENANT, VECTOR.keyId);
    partnerSecret = issued.secret;
    key = {
      id: VECTOR.keyId,
      tenantId: KEY_TENANT,
      scopes: ['tracking:write'],
      sealedSecret: issued.sealedSecret,
    };
    directory = {
      find: jest.fn((id: string) =>
        Promise.resolve(id === key.id ? key : null),
      ),
      recordUse: jest.fn().mockResolvedValue(undefined),
    };
    dedup = new InMemoryDedupAdapter();
    tenants = {
      find: jest.fn().mockResolvedValue({
        id: KEY_TENANT,
        name: 'Acme',
        status: 'active',
        selfSignup: false,
      }),
    };
    guard = new SignatureGuard(
      directory,
      signatures,
      dedup,
      tenants,
      new Reflector(),
      new InMemoryRateLimitAdapter(),
      new ConfigService({
        RATE_LIMIT_TTL_MS: 60_000,
        RATE_LIMIT_TENANT: 4,
        RATE_LIMIT_API_KEY: 3,
      }),
    );
  });

  describe('quota', () => {
    const call = (nonce: string) =>
      guard.canActivate(
        mockContext({ headers: signedHeaders({ 'x-nonce': nonce }) }),
      );
    const limited = {
      code: ERROR_CODES.RATE_LIMITED,
      metadata: { retryAfterSeconds: '60' },
    };

    it.each([
      ["the key's own quota", 2],
      ['the default quota, for a key without one', undefined],
    ])('refuses calls past %s, and says when to retry', async (_quota, own) => {
      key.requestsPerMinute = own;
      const allowed = own ?? 3;
      for (let i = 0; i < allowed; i += 1) await call(`q-${i}`);
      await expect(call('q-over')).rejects.toMatchObject(limited);
    });

    it("counts every key against its tenant's quota", async () => {
      key.requestsPerMinute = 100;
      for (const n of ['t-1', 't-2', 't-3', 't-4']) await call(n);
      await expect(call('t-5')).rejects.toMatchObject(limited);
    });

    it('does not spend the quota on a replayed request', async () => {
      key.requestsPerMinute = 2;
      await call('r-1');
      for (let i = 0; i < 5; i += 1) {
        await expect(call('r-1')).rejects.toMatchObject({
          code: ERROR_CODES.NONCE_REUSED,
        });
      }
      await expect(call('r-2')).resolves.toBe(true);
    });
  });

  const expectCode = async (headers: Record<string, string>, code: string) => {
    const promise = guard.canActivate(mockContext({ headers }));
    await expect(promise).rejects.toBeInstanceOf(AppError);
    await expect(promise).rejects.toMatchObject({ code, httpStatus: 401 });
  };

  it('shared test vector produces the pinned signature (SDK sync check)', () => {
    const canonical = buildCanonicalString(
      VECTOR.method,
      VECTOR.path,
      VECTOR.timestamp,
      VECTOR.nonce,
      VECTOR.body,
    );
    expect(canonical).toBe(
      `POST\n${VECTOR.path}\n${VECTOR.timestamp}\n${VECTOR.nonce}\n` +
        // SHA256 of the body, lowercase hex
        createHash('sha256').update(VECTOR.body).digest('hex'),
    );
    expect(computeSignature(VECTOR.secret, canonical)).toBe(
      VECTOR.expectedSignature,
    );
  });

  it('accepts a correctly signed request, remembers its nonce and records the use of the key', async () => {
    const claim = jest.spyOn(dedup, 'claim');
    await expect(
      guard.canActivate(mockContext({ headers: signedHeaders() })),
    ).resolves.toBe(true);
    expect(claim).toHaveBeenCalledWith(
      SIGNATURE_NONCE_KEY.global(VECTOR.keyId, VECTOR.nonce),
      expect.any(Number),
    );
    expect(directory.recordUse).toHaveBeenCalledWith(key);
  });

  it.each([
    ['a missing header set', () => ({}), ERROR_CODES.SIGNATURE_INVALID],
    [
      'a bad signature',
      () => signedHeaders({ 'x-signature': 'f'.repeat(64) }),
      ERROR_CODES.SIGNATURE_INVALID,
    ],
    [
      'an unknown API key',
      () => signedHeaders({ 'x-api-key': 'nope' }),
      ERROR_CODES.API_KEY_UNKNOWN,
    ],
  ])('rejects %s, consuming no nonce', async (_case, headers, code) => {
    const claim = jest.spyOn(dedup, 'claim');
    await expectCode(headers(), code);
    expect(claim).not.toHaveBeenCalled();
  });

  it('rejects an expired timestamp with SIGNATURE_EXPIRED', async () => {
    const stale = String(Math.floor(Date.now() / 1000) - 301);
    await expectCode(
      signedHeaders({ 'x-timestamp': stale }),
      ERROR_CODES.SIGNATURE_EXPIRED,
    );
    // Nonce must not be consumed before the timestamp check passes
    await expect(
      dedup.claim(SIGNATURE_NONCE_KEY.global(VECTOR.keyId, VECTOR.nonce), 300),
    ).resolves.toBe(true);
  });

  // Reproduces the gap: the nonce was forgotten after 300 s, but a request
  // from a clock running ahead stays valid for up to 600 s.
  it('refuses a replay for as long as the timestamp is valid', async () => {
    jest.useFakeTimers();
    try {
      const ahead = String(Math.floor(Date.now() / 1000) + 299);
      const headers = signedHeaders({ 'x-timestamp': ahead });
      await guard.canActivate(mockContext({ headers }));
      jest.advanceTimersByTime(590_000);
      await expectCode(headers, ERROR_CODES.NONCE_REUSED);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['1.7e9', ' 1700000000', '0x6553f100', '-1', 'soon'])(
    'refuses the timestamp %j before anything reads it',
    (timestamp) =>
      expectCode(
        signedHeaders({ 'x-timestamp': timestamp }),
        ERROR_CODES.SIGNATURE_EXPIRED,
      ),
  );

  it('rejects a replayed nonce with NONCE_REUSED', async () => {
    const headers = signedHeaders();
    await expect(guard.canActivate(mockContext({ headers }))).resolves.toBe(
      true,
    );
    await expectCode(headers, ERROR_CODES.NONCE_REUSED);
  });

  // Reproduces the gap: the signed tier took its tenant from the unsigned
  // X-Tenant-ID header, so any key holder could write into any tenant.
  it.each<[string, Record<string, string>]>([
    ['no tenant header', {}],
    ['a header naming that tenant', { 'x-tenant-id': KEY_TENANT }],
  ])(
    'runs the request in the tenant the API key is bound to, given %s',
    async (_case, extra) => {
      const request: MockRequest = {};
      const headers = { ...signedHeaders(), ...extra };
      await expect(
        guard.canActivate(mockContext({ headers }, request)),
      ).resolves.toBe(true);
      expect(request.tenantId).toBe(KEY_TENANT);
    },
  );

  it('rejects a tenant header naming another tenant, without consuming the nonce', async () => {
    const claim = jest.spyOn(dedup, 'claim');
    const request: MockRequest = { tenantId: 'globex' };
    const headers = { ...signedHeaders(), 'x-tenant-id': 'globex' };
    const promise = guard.canActivate(mockContext({ headers }, request));
    await expect(promise).rejects.toMatchObject({
      code: 'TENANT_MISMATCH',
      httpStatus: 403,
    });
    expect(claim).not.toHaveBeenCalled();
  });

  it.each([
    ['revoked', { revokedAt: new Date() }],
    ['expired', { expiresAt: new Date(Date.now() - 1000) }],
  ])('tells the holder of a %s key so, and nobody else', async (_, stopped) => {
    Object.assign(key, stopped);
    await expectCode(signedHeaders(), ERROR_CODES.API_KEY_INACTIVE);
    await expectCode(
      signedHeaders({ 'x-signature': 'f'.repeat(64) }),
      ERROR_CODES.SIGNATURE_INVALID,
    );
    expect(directory.recordUse).not.toHaveBeenCalled();
  });

  // Reproduces the gap: a body no parser took was checked as an empty one, so
  // a signature over nothing passed for whatever was sent.
  it('refuses a body it has no raw bytes of', async () => {
    const context = (sent: Record<string, string>) => {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const request: MockRequest = {};
      const made = mockContext(
        {
          headers: {
            ...sent,
            'x-api-key': VECTOR.keyId,
            'x-timestamp': timestamp,
            'x-nonce': VECTOR.nonce,
            'x-signature': computeSignature(
              partnerSecret,
              buildCanonicalString(
                VECTOR.method,
                VECTOR.path,
                timestamp,
                VECTOR.nonce,
                '',
              ),
            ),
          },
        },
        request,
      );
      Object.assign(request, { rawBody: undefined });
      return made;
    };
    for (const [name, value] of [
      ['content-length', '12'],
      ['transfer-encoding', 'chunked'],
    ]) {
      await expect(
        guard.canActivate(context({ [name]: value })),
      ).rejects.toMatchObject({
        code: ERROR_CODES.SIGNATURE_INVALID,
      });
    }
    await expect(
      guard.canActivate(context({ 'content-length': '0' })),
    ).resolves.toBe(true);
  });

  it("refuses a key without the route's scope, and any key on a route that names none", async () => {
    const headers = signedHeaders();
    await expect(
      guard.canActivate(mockContext({ headers }, {}, 'unscoped')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    key.scopes = [];
    await expect(
      guard.canActivate(mockContext({ headers })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  // Reproduces the gap: the key of a suspended tenant kept working.
  it.each([
    ['suspended', 'TENANT_INACTIVE'],
    [null, 'TENANT_NOT_FOUND'],
  ])(
    'rejects a key whose tenant is %s, without consuming the nonce',
    async (status, code) => {
      tenants.find.mockResolvedValueOnce(
        status && { id: KEY_TENANT, name: 'Acme', status, selfSignup: false },
      );
      const headers = signedHeaders();
      await expect(
        guard.canActivate(mockContext({ headers })),
      ).rejects.toMatchObject({ code });
      await expect(guard.canActivate(mockContext({ headers }))).resolves.toBe(
        true,
      );
    },
  );
});
