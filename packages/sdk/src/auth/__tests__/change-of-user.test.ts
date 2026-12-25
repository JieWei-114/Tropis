import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi, type ApiWithAdmin } from '../../api';
import { jwt } from './storage';

/** One browser: its tabs have one refresh cookie, that of who signed in last. */
describe('two people in one browser', () => {
  let cookie: string | null;
  let calls: string[];
  let tabs: ApiWithAdmin[];

  beforeEach(() => {
    cookie = null;
    calls = [];
    tabs = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const call = new URL(url).pathname.split('/').pop()!;
      calls.push(call);
      if (call === 'login') {
        cookie = (JSON.parse(init.body as string) as { email: string }).email;
      }
      if (call === 'login' || call === 'refresh') {
        return cookie
          ? Response.json({ accessToken: jwt(600, { sub: cookie }) })
          : new Response(null, { status: 204 });
      }
      return Response.json({ code: 'unauthenticated' }, { status: 401 });
    });
  });
  afterEach(() => {
    tabs.forEach((tab) => tab.close());
    vi.unstubAllGlobals();
  });

  const openTab = () => {
    const tab = createApi({
      rpcBaseUrl: 'http://rpc.test',
      adminRpcBaseUrl: 'http://admin.test',
      restBaseUrl: 'http://api.test',
    });
    tabs.push(tab);
    return tab;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

  // Reproduces the gap: the refresh brought the other person's token, and the
  // call was sent again in their name.
  it.each([
    [
      'GrantPoints',
      (api: ApiWithAdmin) =>
        api.admin.grantPoints({ userId: 'eve', points: 5, reason: 'other' }),
    ],
    [
      'avatar',
      (api: ApiWithAdmin) => api.uploadAvatar('ann', new File(['x'], 'x.png')),
    ],
  ])('never repeats %s as somebody else', async (name, send) => {
    const tab = openTab();
    tab.session.setToken(jwt(600, { sub: 'ann' }));
    cookie = 'bob';

    await expect(send(tab)).rejects.toThrow();

    expect(calls).toEqual([name, 'refresh']);
    expect(tab.session.getUserId()).toBe('bob');
  });

  it('follows a sign-in in another tab, once, and not of the same person', async () => {
    const [one, two] = [openTab(), openTab()];
    await one.login('ann', 'password1');
    await vi.waitFor(() => expect(two.session.getUserId()).toBe('ann'));

    await two.login('bob', 'password1');
    await vi.waitFor(() => expect(one.session.getUserId()).toBe('bob'));
    const token = one.session.getToken();
    await two.login('bob', 'password1');
    await settle();

    expect(calls).toEqual(['login', 'refresh', 'login', 'refresh', 'login']);
    expect(one.session.getToken()).toBe(token);
  });
});
