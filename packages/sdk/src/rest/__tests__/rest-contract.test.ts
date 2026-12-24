import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRefresher } from '../../auth/refresh';
import { parseApiError } from '../../errors/index';
import { createRestClient } from '../index';

/** The answers the backend's own test proves it gives (rest-contract.spec.ts). */
const CONTRACT = JSON.parse(
  readFileSync(
    new URL('../../../../../testdata/rest/contract.json', import.meta.url),
    'utf8',
  ),
) as Record<string, { status: number; body?: unknown }>;

function answer(name: string): void {
  const { status, body } = CONTRACT[name];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(body === undefined ? null : JSON.stringify(body), {
          status,
        }),
    ),
  );
}

describe('the SDK reads what the REST endpoints answer', () => {
  afterEach(() => vi.unstubAllGlobals());

  const client = (nativeSession = false) =>
    createRestClient({ baseUrl: 'http://api.test', nativeSession });

  it('login, in a browser and in a native shell', async () => {
    answer('loginWeb');
    const web = await client().login('a@example.com', 'password1');
    expect(web.accessToken).toBe('access-1');
    expect(web.refreshToken).toBeUndefined();

    answer('loginNative');
    const native = await client(true).login('a@example.com', 'password1');
    expect(native).toEqual({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    });
  });

  it('a problem document', async () => {
    answer('loginInvalid');
    const err = await client()
      .login('nope', 'password1')
      .catch((e: unknown) => e);
    expect(parseApiError(err)).toMatchObject({
      code: 'VALIDATION_FAILED',
      status: 400,
      retryable: false,
      fieldErrors: [{ field: 'email', description: 'email must be an email' }],
    });
  });

  it('a refresh with no session: signed out, not an error', async () => {
    answer('refreshWithoutSession');
    const tokens = { setToken: vi.fn(), clearToken: vi.fn() };
    await expect(createRefresher('http://api.test', tokens)()).resolves.toBe(
      null,
    );
    expect(tokens.clearToken).toHaveBeenCalled();
    expect(tokens.setToken).not.toHaveBeenCalled();
  });

  it('an uploaded avatar', async () => {
    answer('avatarUploaded');
    const url = await client().uploadAvatar('u1', new File(['x'], 'a.png'));
    expect(url).toMatch(/^https:\/\/objects\.example\.com\//);
  });

  it('health, up and down', async () => {
    answer('healthOk');
    await expect(client().getHealth()).resolves.toEqual({ status: 'ok' });
    answer('healthDown');
    await expect(client().getHealth()).resolves.toEqual({ status: 'error' });
  });
});
