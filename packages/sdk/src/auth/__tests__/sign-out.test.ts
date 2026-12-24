import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../api';
import { jwt } from './storage';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('signing out while a refresh is in flight', () => {
  // Reproduces the gap: the refresh ended after the sign-out, so its new token
  // signed the person in again, and the server had revoked only the old one.
  it('waits for it, revokes the new token, and stays signed out', async () => {
    // Arrange
    let stored: string | null = 'rt-1';
    let answerRefresh: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn((url: string, _init: RequestInit) =>
      url.endsWith('/refresh')
        ? new Promise<Response>((resolve) => (answerRefresh = resolve))
        : Promise.resolve(new Response(null, { status: 204 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const api = createApi({
      rpcBaseUrl: 'http://rpc.test',
      restBaseUrl: 'http://api.test',
      secureTokenStore: {
        get: async () => stored,
        set: async (token) => void (stored = token),
        clear: async () => void (stored = null),
      },
    });

    // Act
    const refreshed = api.session.refresh();
    const left = api.logout();
    const asked = api.session.refresh.outcome();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const renewed = jwt(700);
    answerRefresh(
      Response.json({ accessToken: renewed, refreshToken: 'rt-2' }),
    );
    await Promise.all([refreshed, left]);

    // Assert
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/api/auth/native/refresh',
      '/api/auth/native/logout',
    ]);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      body: '{"refreshToken":"rt-2"}',
      headers: { Authorization: `Bearer ${renewed}` },
    });
    expect(await asked).toEqual({ status: 'ended' });
    expect(api.session.getToken()).toBeNull();
    expect(stored).toBeNull();
  });
});
