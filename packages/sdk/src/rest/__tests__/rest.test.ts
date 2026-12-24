import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiRequestError,
  NetworkError,
  parseApiError,
} from '../../errors/index';
import { createRestClient } from '../index';

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';

function problemResponse(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/problem+json',
      'x-request-id': TRACE_ID,
    },
  });
}

describe('rest client errors', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const client = () =>
    createRestClient({ baseUrl: 'http://api.test', getToken: () => null });

  // The backend answers RFC 9457 problem details, which have no `message`
  // member — reading one surfaced only the bare code to the login screen.
  it('surfaces the field reasons of a validation problem on login', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        problemResponse(400, {
          type: 'https://errors.tropis.dev/validation-failed',
          title: 'One or more fields are invalid.',
          status: 400,
          code: 'VALIDATION_FAILED',
          traceId: TRACE_ID,
          retryable: false,
          errors: [
            {
              field: 'password',
              description:
                'password must be longer than or equal to 8 characters',
            },
          ],
        }),
      ),
    );

    const err = await client()
      .login('a@b.co', 'short')
      .catch((e) => e);

    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.message).toBe(
      'password must be longer than or equal to 8 characters',
    );
    expect(parseApiError(err)).toMatchObject({
      code: 'VALIDATION_FAILED',
      traceId: TRACE_ID,
      fieldErrors: [{ field: 'password' }],
    });
  });

  it('surfaces the problem title of a rejected login', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        problemResponse(401, {
          type: 'https://errors.tropis.dev/unauthorized',
          title: 'Invalid credentials.',
          status: 401,
          code: 'UNAUTHORIZED',
          retryable: false,
        }),
      ),
    );

    const err = await client()
      .login('a@b.co', 'wrong-password')
      .catch((e) => e);

    expect(err.message).toBe('Invalid credentials.');
    expect(parseApiError(err)).toMatchObject({
      code: 'UNAUTHORIZED',
      isAuth: true,
    });
  });
});

describe('rest client tenant', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('names the configured tenant on login, which carries no token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ accessToken: 'a', refreshToken: 'r' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createRestClient({
      baseUrl: 'http://api.test',
      tenantId: 'acme',
    }).login('a@b.co', 'password1');

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.headers).toMatchObject({ 'x-tenant-id': 'acme' });
  });
});

describe('rest client trace context', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const headersOf = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(
      ([, init]) => (init as RequestInit).headers as Record<string, string>,
    );

  it('sends a fresh traceparent on login when no trace is active', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ accessToken: 'a', refreshToken: 'r' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createRestClient({ baseUrl: 'http://api.test' }).login(
      'a@b.co',
      'password1',
    );

    expect(headersOf(fetchMock)[0]!.traceparent).toMatch(
      /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/,
    );
  });

  it('propagates the caller-provided traceparent on both attempts of a refreshed call', async () => {
    const active = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ url: 'https://cdn/x.png' }), {
          status: 200,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await createRestClient({
      baseUrl: 'http://api.test',
      getToken: () => 'tok',
      refresh: async () => 'tok-2',
      traceparent: () => active,
    }).uploadAvatar('u1', new File(['x'], 'a.png'));

    expect(headersOf(fetchMock).map((h) => h.traceparent)).toEqual([
      active,
      active,
    ]);
  });
});

describe('rest client OAuth code exchange', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the one-time code with the verifier and returns the access token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ accessToken: 'at' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const tokens = await createRestClient({
      baseUrl: 'http://api.test/',
    }).exchangeOAuthCode('one-time', 'verifier-1');

    expect(tokens).toEqual({ accessToken: 'at' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://api.test/api/auth/oauth/exchange');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(init.headers['x-tropis-client']).toBe('1');
    expect(JSON.parse(init.body)).toEqual({
      code: 'one-time',
      verifier: 'verifier-1',
    });
  });

  it('surfaces a rejected code as an API error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        problemResponse(401, {
          type: 'https://errors.tropis.dev/oauth-code-invalid',
          title: 'The sign-in code is invalid or has expired.',
          status: 401,
          code: 'OAUTH_CODE_INVALID',
          traceId: TRACE_ID,
          retryable: false,
        }),
      ),
    );
    const err = await createRestClient({ baseUrl: 'http://api.test' })
      .exchangeOAuthCode('stale', 'v')
      .catch((e) => e);
    expect(parseApiError(err)).toMatchObject({ code: 'OAUTH_CODE_INVALID' });
  });
});

describe('rest client auth endpoints', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('logs in with credentials and the client header, with no refresh token in the body', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ accessToken: 'a' }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const res = await createRestClient({ baseUrl: 'http://api.test' }).login(
      'a@b.co',
      'password1',
    );

    expect(res).toEqual({ accessToken: 'a' });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.credentials).toBe('include');
    expect(init.headers).toMatchObject({ 'x-tropis-client': '1' });
  });

  it('logs out with the cookie, the client header and the bearer token, and no body', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await createRestClient({
      baseUrl: 'http://api.test',
      getToken: () => 'tok',
    }).logout();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/api/auth/logout');
    expect(init.credentials).toBe('include');
    expect(init.body).toBeUndefined();
    expect(init.headers).toMatchObject({
      'x-tropis-client': '1',
      Authorization: 'Bearer tok',
    });
  });

  // Reproduces the gap: the failure was swallowed, so the caller took a
  // session that is still valid for one that was revoked.
  it('says so when a logout did not get through', async () => {
    const { logout } = createRestClient({ baseUrl: 'http://api.test' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')));
    await expect(logout()).rejects.toBeInstanceOf(NetworkError);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
    );
    await expect(logout()).rejects.toMatchObject({ status: 503 });
  });

  it('reads the avatar URL, and null for someone without a picture', async () => {
    const { avatarUrl } = createRestClient({ baseUrl: 'http://api.test' });
    const answers = [
      Response.json({ url: 'https://s3.test/a.png' }),
      Response.json({ url: null }),
      new Response(null, { status: 204 }),
      new Response(null, { status: 404 }),
    ];
    const fetchMock = vi.fn(() => Promise.resolve(answers.shift()!));
    vi.stubGlobal('fetch', fetchMock);

    const urls = [];
    while (answers.length) urls.push(await avatarUrl('u/1'));

    expect(urls).toEqual(['https://s3.test/a.png', null, null, null]);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://api.test/api/users/u%2F1/avatar-url',
      expect.anything(),
    );
  });

  it('builds the OAuth start URL with the challenge', () => {
    expect(
      createRestClient({ baseUrl: 'http://api.test/' }).oauthStartUrl(
        'github',
        'abc-_',
      ),
    ).toBe('http://api.test/api/auth/github?challenge=abc-_');
  });
});

describe('rest client health', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('says whether the server can take traffic', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ status: 'ok' }), { status: 200 }),
        )
        .mockResolvedValueOnce(
          problemResponse(503, {
            type: 'https://errors.tropis.dev/health-check-failed',
            title: 'One or more dependencies are unavailable.',
            status: 503,
            code: 'HEALTH_CHECK_FAILED',
            retryable: true,
          }),
        ),
    );
    const rest = createRestClient({ baseUrl: 'http://api.test' });
    expect(await rest.getHealth()).toEqual({ status: 'ok' });
    expect(await rest.getHealth()).toEqual({ status: 'error' });
  });

  it('throws on a body that is no health report', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('<html>', { status: 502 })),
    );
    const err = await createRestClient({ baseUrl: 'http://api.test' })
      .getHealth()
      .catch((e) => e);
    expect(parseApiError(err)).toMatchObject({ code: 'BAD_GATEWAY' });
  });
});
