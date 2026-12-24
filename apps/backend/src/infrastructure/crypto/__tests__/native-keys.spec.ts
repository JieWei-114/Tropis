import { Code, ConnectError, createRouterTransport } from '@connectrpc/connect';
import type { ServiceImpl } from '@connectrpc/connect';
import { HEADERS } from '@tropis/shared';
import { ConfigService } from '@nestjs/config';
import { ErrorInfoSchema } from '../../../gen/google/rpc/error_details_pb';
import { KeysService } from '../../../gen/keys/internal/v1/keys_pb';
import { isAppError } from '../../../kernel/errors';
import { toTenantId } from '../../../kernel/keyspace';
import {
  NativeKeysAdapter,
  type KeysTokens,
} from '../adapters/native/native-keys.adapter';
import { nativeKeys } from '../keys-adapter';
import { TokenKeysModule } from '../token-keys.module';
import { describeKeyHolder, localKeyHolder } from './keys.conformance';

// The real Rust service runs the same suite in
// test/conformance/keys.conformance.spec.ts.
describeKeyHolder('local', localKeyHolder);

const TOKEN = 'keys-service-token-for-unit-tests-32';
const ADMIN_TOKEN = 'keys-admin-token-for-unit-tests-32ch';
const REQUEST = {
  method: 'POST',
  path: '/p',
  timestamp: '1700000000',
  nonce: 'n',
  body: Buffer.alloc(0),
  keyId: 'svc',
};
const KEY = { tenantId: toTenantId('acme'), sealedSecret: 'v1.sealed' };
const CLAIMS = {
  sub: 'u1',
  email: 'a@example.com',
  tenantId: 'acme',
  jti: 't1',
  tv: 3,
};

const adapterAnswering = (
  impl: Partial<ServiceImpl<typeof KeysService>>,
  tokens: KeysTokens = { signIn: TOKEN, admin: ADMIN_TOKEN },
) =>
  new NativeKeysAdapter(
    'http://unused',
    tokens,
    createRouterTransport(({ service }) => service(KeysService, impl)),
  );

const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (err: unknown) => (isAppError(err) ? err.code : `raw ${String(err)}`),
  );

describe('NativeKeysAdapter', () => {
  it('sends each call with the token of the role it belongs to', async () => {
    const seen: (string | null)[] = [];
    const see = (ctx: { requestHeader: Headers }) =>
      seen.push(ctx.requestHeader.get(HEADERS.SERVICE_TOKEN));
    const keys = adapterAnswering({
      signAccessToken: (_r, ctx) => (see(ctx), { token: 't' }),
      tagHmac: (_r, ctx) => (see(ctx), { tag: 't' }),
      verifyHmac: (_r, ctx) => (see(ctx), { valid: true }),
      issueApiKeySecret: (_r, ctx) => (see(ctx), { secret: 's' }),
      verifySignature: (_r, ctx) => (see(ctx), { valid: true, reason: 'OK' }),
    });
    await keys.tokens.sign(CLAIMS, 900);
    await keys.hmac.tag('refresh-token', 'd');
    await keys.hmac.verify('oauth-state', 'd', 't');
    await keys.signatures.verify(REQUEST, 'sig', KEY);
    await keys.signatures.issueSecret(KEY.tenantId, 'ak');
    await keys.signatures.health();
    expect(seen).toEqual([TOKEN, TOKEN, TOKEN, TOKEN, ADMIN_TOKEN, TOKEN]);
  });

  it('admin role: probes with its own token, having no other', async () => {
    const seen: (string | null)[] = [];
    const keys = adapterAnswering(
      {
        verifySignature: (_r, ctx) => (
          seen.push(ctx.requestHeader.get(HEADERS.SERVICE_TOKEN)),
          { valid: true, reason: 'OK' }
        ),
      },
      { admin: ADMIN_TOKEN },
    );
    await expect(keys.signatures.health()).resolves.toMatchObject({
      status: 'up',
    });
    expect(seen).toEqual([ADMIN_TOKEN]);
  });

  it('refuses to start without a token', () => {
    expect(() => new NativeKeysAdapter('http://unused', {})).toThrow(
      /KEYS_SERVICE_TOKEN.*KEYS_ADMIN_TOKEN/,
    );
  });

  it.each(['SIGNATURE_EXPIRED', 'API_KEY_UNKNOWN', 'SIGNATURE_INVALID'])(
    'surfaces the %s reason as its catalog code',
    async (reason) => {
      const keys = adapterAnswering({
        verifySignature: () => ({ valid: false, reason }),
      });
      expect(await codeOf(keys.signatures.verify(REQUEST, 's', KEY))).toBe(
        reason,
      );
    },
  );

  it('does not pass a refusal without a known reason', async () => {
    const keys = adapterAnswering({
      verifySignature: () => ({ reason: 'OK' }),
    });
    expect(await codeOf(keys.signatures.verify(REQUEST, 's', KEY))).toBe(
      'BAD_GATEWAY',
    );
  });

  it('maps the ErrorInfo reason of a service error to its catalog code', async () => {
    const keys = adapterAnswering({
      signAccessToken: () => {
        throw new ConnectError('no', Code.PermissionDenied, undefined, [
          {
            desc: ErrorInfoSchema,
            value: { reason: 'FORBIDDEN', domain: 'tropis' },
          },
        ]);
      },
    });
    expect(await codeOf(keys.tokens.sign(CLAIMS, 900))).toBe('FORBIDDEN');
  });

  it.each([
    [Code.Unavailable, 'SERVICE_UNAVAILABLE'],
    [Code.DeadlineExceeded, 'GATEWAY_TIMEOUT'],
    [Code.Internal, 'BAD_GATEWAY'],
  ])(
    'never surfaces a bare service error as INTERNAL (%s)',
    async (code, expected) => {
      const keys = adapterAnswering({
        tagHmac: () => {
          throw new ConnectError('boom', code);
        },
      });
      expect(await codeOf(keys.hmac.tag('refresh-token', 'd'))).toBe(expected);
    },
  );

  it('reports an unreachable service as SERVICE_UNAVAILABLE, and down', async () => {
    const keys = new NativeKeysAdapter('http://127.0.0.1:1', {
      signIn: TOKEN,
    });
    expect(await codeOf(keys.tokens.sign(CLAIMS, 900))).toBe(
      'SERVICE_UNAVAILABLE',
    );
    await expect(keys.signatures.health()).resolves.toMatchObject({
      status: 'down',
      adapter: 'native',
    });
  });

  it('rejects a timestamp that is not integer seconds', async () => {
    const keys = adapterAnswering({});
    await expect(
      keys.signatures.verify({ ...REQUEST, timestamp: '1.5' }, 's', KEY),
    ).rejects.toBeInstanceOf(RangeError);
  });
});

describe('KEYS_ADAPTER', () => {
  const config = (env: Record<string, string>) => new ConfigService(env);
  const NATIVE = { KEYS_ADAPTER: 'native', KEYS_SERVICE_URL: 'http://keys' };

  it('keeps the keys in this process unless told otherwise', () => {
    expect(nativeKeys(config({}))).toBeNull();
    expect(
      nativeKeys(config({ ...NATIVE, KEYS_SERVICE_TOKEN: TOKEN })),
    ).toBeInstanceOf(NativeKeysAdapter);
  });

  // The internal role verifies tokens and has no token for the keys service.
  it('native: verifying tokens needs only the public keys', () => {
    const [provider] = TokenKeysModule.forRoot().providers as unknown as [
      { useFactory: (c: ConfigService) => unknown },
    ];
    expect(() =>
      provider.useFactory(
        config({
          ...NATIVE,
          JWT_PUBLIC_KEYS: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo',
        }),
      ),
    ).not.toThrow();
  });
});
