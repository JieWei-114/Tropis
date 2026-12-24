import { test, expect } from '@playwright/test';
import {
  expectAuthenticated,
  liveBadge,
  loginAsAdmin,
  logout,
  registerAndLogin,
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
});
