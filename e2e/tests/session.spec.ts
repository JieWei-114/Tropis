import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import {
  ADMIN,
  expectAuthenticated,
  freshUser,
  liveBadge,
  login,
  loginAsAdmin,
  logout,
  registerAndLogin,
  rowFor,
  searchFor,
} from './helpers';

/** What happens to a session after the sign-in: it ends, renews, reconnects. */
test.describe('session', () => {
  const signInForm = 'login-email';

  test('a sign-out holds after a reload and reaches the other tabs', async ({
    context,
    page,
  }) => {
    await registerAndLogin(page);
    const other = await context.newPage();
    await other.goto('/users');
    await expectAuthenticated(other);

    await logout(page);

    await expect(other.getByTestId(signInForm)).toBeVisible();
    await page.reload();
    await expect(page.getByTestId(signInForm)).toBeVisible();
  });

  test('an access token the server no longer takes is renewed unnoticed', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    // The answer to an expired token, which takes 15 minutes to wait for.
    let refused = 0;
    await page.route(/UserAdminService\/SearchUsers/, async (route) => {
      if (refused++ > 0) return route.fallback();
      return route.fulfill({
        status: 401,
        headers: {
          'access-control-allow-origin': new URL(page.url()).origin,
          'access-control-allow-credentials': 'true',
        },
        json: { code: 'unauthenticated', message: 'token expired' },
      });
    });
    const renewed = page.waitForResponse((r) =>
      r.url().endsWith('/auth/refresh'),
    );

    await page.getByPlaceholder(/Search by name or email/).fill('admin');

    expect((await renewed).ok()).toBe(true);
    await expect(
      page.getByRole('row', { name: /admin@example\.com/ }),
    ).toBeVisible();
    await expectAuthenticated(page);
  });

  test('a sign-in link that is incomplete or used says so and leads back', async ({
    page,
  }) => {
    for (const link of ['/auth/callback', '/auth/callback#code=used']) {
      await page.goto('about:blank');
      await page.goto(link);
      await expect(page.getByTestId('oauth-error')).toBeVisible();
      // The code is not left in the address, to be shared or bookmarked.
      expect(new URL(page.url()).hash).toBe('');
      await page.getByRole('button', { name: 'Back to sign in' }).click();
      await expect(page.getByTestId(signInForm)).toBeVisible();
    }
  });

  test('a sign-in through a provider ends on the page it began', async ({
    page,
  }) => {
    // The provider is what a test has none of. It is answered for here, and so
    // is the exchange of its code: with a session of the seeded admin.
    // After whatever settings the site itself is served with.
    await page.route('**/config.js', async (route) => {
      const response = await route.fetch();
      const settings = `${await response.text()}
        window.__TROPIS_CONFIG__ = {
          ...window.__TROPIS_CONFIG__, VITE_OAUTH_PROVIDERS: 'google',
        };`;
      return route.fulfill({ response, body: settings });
    });
    let challenge: string | null = null;
    await page.route(/\/api\/auth\/google\?/, (route) => {
      challenge = new URL(route.request().url()).searchParams.get('challenge');
      const callback = new URL('/auth/callback#code=one-time', page.url()).href;
      return route.fulfill({
        contentType: 'text/html',
        body: `<script>location.replace(${JSON.stringify(callback)})</script>`,
      });
    });
    let exchanged: { code?: string; verifier?: string } = {};
    await page.route('**/api/auth/oauth/exchange', async (route) => {
      exchanged = route.request().postDataJSON() as typeof exchanged;
      return route.fulfill({
        response: await route.fetch({
          url: route.request().url().replace('oauth/exchange', 'login'),
          postData: ADMIN,
        }),
      });
    });

    await page.goto('/stack');
    await page.getByTestId('oauth-google').click();

    await expectAuthenticated(page);
    await expect(page).toHaveURL(/\/stack$/);
    expect(exchanged.code).toBe('one-time');
    // What the sign-in began with belongs to what ended it (PKCE).
    const digest = createHash('sha256').update(exchanged.verifier!);
    expect(digest.digest('base64url')).toBe(challenge);
    await page.unrouteAll();
    await page.reload();
    await expectAuthenticated(page);
  });

  test('a member is told which page is not theirs, and has the others', async ({
    page,
  }) => {
    await registerAndLogin(page); // lands on /users, which is for admins

    await expect(
      page.getByRole('heading', { name: /not open to your account/ }),
    ).toBeVisible();
    const menu = page.getByRole('navigation').first();
    await expect(menu.getByRole('link', { name: 'Users' })).toHaveCount(0);
    await menu.getByRole('link', { name: 'System' }).click();
    await expect(page).toHaveURL(/\/stack/);
  });

  test('a panel that gets no answer leaves the rest of its page', async ({
    page,
  }) => {
    await page.route(/AnalyticsService\/GetMinutely/, (route) => route.abort());
    await loginAsAdmin(page);
    await page.goto('/analytics');

    await expect(page.getByText("Couldn't load this.")).toHaveCount(1);
    await expect(page.getByText('Latest events')).toBeVisible();
    await expect(page.getByText('last 24 hours').first()).toBeVisible();
  });

  test('live updates come back once the server can be reached again', async ({
    page,
  }) => {
    const stream = /\/api\/realtime\/events/;
    await page.route(stream, (route) => route.abort());
    await loginAsAdmin(page);
    await expect(page.getByText('Connecting…').first()).toBeVisible();

    await page.unroute(stream);

    await expect(liveBadge(page)).toBeVisible({ timeout: 45_000 });
  });

  test('an admin changes their own account and stays signed in', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    const search = page.getByPlaceholder(/Search by name or email/);
    await search.fill('admin@example.com');
    const row = page.getByRole('row', { name: /admin@example\.com/ });
    await row.getByRole('button', { name: 'Edit' }).click();
    const modal = page.getByRole('dialog');
    const age = modal.getByTestId('user-age');
    const next = (await age.inputValue()) === '41' ? '42' : '41';
    await age.fill(next);
    await modal.getByRole('button', { name: 'Save changes' }).click();

    await expect(modal).toHaveCount(0);
    await page.reload();
    await expectAuthenticated(page);
    await row.getByRole('button', { name: 'Edit' }).click();
    await expect(age).toHaveValue(next);
  });

  test("a new email and password of one's own take the current password", async ({
    page,
  }) => {
    test.slow(); // three sign-ins, and a search index that has to catch up
    const user = freshUser('own');
    const next = { email: `new-${user.email}`, password: 'Another-pass-456' };
    const find = (email: string) =>
      expect(async () => {
        await searchFor(page, user.name);
        await expect(rowFor(page, email)).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 60_000, intervals: [3_000] });
    const modal = page.getByRole('dialog');

    // An admin of their own: only admins reach the form.
    await loginAsAdmin(page);
    await page.getByRole('button', { name: 'Add user' }).click();
    await modal.getByTestId('user-name').fill(user.name);
    await modal.getByTestId('user-email').fill(user.email);
    await modal.getByTestId('user-password').fill(user.password);
    await modal.getByRole('button', { name: 'Create' }).click();
    await expect(modal).toHaveCount(0);
    await find(user.email);
    await rowFor(page, user.email).getByLabel('Role').selectOption('admin');
    await rowFor(page, user.email)
      .getByRole('alert')
      .getByRole('button')
      .first()
      .click();
    await expect(rowFor(page, user.email).getByRole('alert')).toHaveCount(0);
    await logout(page);

    await login(page, user.email, user.password);
    await expectAuthenticated(page);
    await find(user.email);
    await rowFor(page, user.email)
      .getByRole('button', { name: 'Edit' })
      .click();
    await modal.getByTestId('user-email').fill(next.email);
    await modal.getByTestId('user-password').fill(next.password);
    const save = modal.getByRole('button', { name: 'Save changes' });
    await save.click();
    const current = modal.getByTestId('user-current-password');
    await expect(current).toHaveAttribute('aria-invalid', 'true');
    await current.fill('not-the-password');
    await save.click();
    await expect(modal.getByRole('alert')).toBeVisible();
    await current.fill(user.password);
    await save.click();
    await expect(modal).toHaveCount(0);

    await page.context().clearCookies();
    await login(page, next.email, next.password);
    await expectAuthenticated(page);

    // Leaves no admin behind that nobody knows of.
    await page.context().clearCookies();
    await loginAsAdmin(page);
    await find(next.email);
    const row = rowFor(page, next.email);
    await row.getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(600); // the armed button ignores a double click
    await row.getByRole('button', { name: 'Confirm' }).click();
    await expect(row).toHaveCount(0);
  });

  test('the tabs of a browser share one stream and one socket', async ({
    context,
    page,
  }) => {
    const opened: string[] = [];
    context.on('request', (r) => {
      if (r.url().endsWith('/api/realtime/events') && r.method() === 'GET')
        opened.push('stream');
    });
    const sockets = (p: typeof page) =>
      p.on('websocket', (ws) => {
        if (ws.url().includes('/socket.io/')) opened.push('socket');
      });
    sockets(page);
    await loginAsAdmin(page);
    await expect(liveBadge(page)).toBeVisible();

    const other = await context.newPage();
    sockets(other);
    await other.goto('/users');
    await expect(liveBadge(other)).toBeVisible();
    await searchFor(other, 'admin');
    const online = rowFor(other, 'admin@example\\.com').getByRole('img', {
      name: 'Online',
    });
    await expect(online).toBeVisible();
    expect(opened.sort()).toEqual(['socket', 'stream']);

    // The other one goes on by itself once this one is gone.
    await page.close();

    await expect.poll(() => opened).toHaveLength(4);
    await expect(liveBadge(other)).toBeVisible();
    await expect(online).toBeVisible();
  });
});
