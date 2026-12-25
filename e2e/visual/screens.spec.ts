import { test, expect, type Page } from '@playwright/test';

/**
 * One picture per screen, theme and width. They catch what no assertion
 * names: a token that changed a colour somewhere else, a column that slid, a
 * control that lost its border.
 */
const SIZES = {
  desktop: { width: 1280, height: 860 },
  phone: { width: 390, height: 844 },
};
const PAGES = {
  analytics: 'Visitors per day',
  events: 'user-000078',
  users: 'admin@example.com',
  points: 'viewer@example.com',
  operations: 'Changed a user',
  stack: 'Temporal',
};

async function start(page: Page, theme: string, path: string) {
  // The clock stands still, so every time and chart axis is the same.
  await page.clock.setFixedTime(new Date('2026-03-04T10:20:30Z'));
  await page.addInitScript((t) => {
    localStorage.setItem('theme', t);
    localStorage.setItem('trk_consent', 'denied');
  }, theme);
  await page.goto(`${path}?mock-push=0`);
  await expect(page.getByTestId('login-email')).toBeVisible();
}

async function signIn(page: Page, who = 'admin') {
  await page.getByTestId('login-email').fill(`${who}@example.com`);
  await page.getByTestId('login-password').fill('Password123!');
  await page.getByRole('button', { name: 'Sign in' }).last().click();
  // Left there, it would sometimes open the tooltip of a chart below it.
  await page.mouse.move(0, 0);
}

for (const theme of ['light', 'dark']) {
  for (const [size, viewport] of Object.entries(SIZES)) {
    test.describe(`${theme}, ${size}`, () => {
      test.use({ viewport });

      test('sign-in and register', async ({ page }) => {
        await start(page, theme, '/');
        await expect(page).toHaveScreenshot(`sign-in-${size}-${theme}.png`);
        await page.getByRole('button', { name: 'Register' }).click();
        await expect(page).toHaveScreenshot(`register-${size}-${theme}.png`);
      });

      test('a version that is too old', async ({ page }) => {
        await page.addInitScript(
          (t) => localStorage.setItem('theme', t),
          theme,
        );
        await page.goto('/?mock-too-old=1');
        await expect(page.getByText('Time to update Tropis')).toBeVisible();
        // It changes with each release, and a mask over it would change width.
        await page
          .getByText(/^Your version/)
          .evaluate((el) => (el.textContent = 'Your version: 1.2.3'));
        await expect(page).toHaveScreenshot(`update-${size}-${theme}.png`);
      });

      for (const [name, content] of Object.entries(PAGES)) {
        test(name, async ({ page }) => {
          await start(page, theme, `/${name}`);
          await signIn(page);
          // The dev server compiles a page when it is first asked for.
          await expect(page.getByText(content).first()).toBeVisible({
            timeout: 30_000,
          });
          await expect(
            page
              .getByText('Live', { exact: true })
              .locator('visible=true')
              .first(),
          ).toBeVisible();
          // A part further down may still be a grey block of another height.
          await expect(page.locator('main .animate-pulse')).toHaveCount(0, {
            timeout: 30_000,
          });
          await expect(page).toHaveScreenshot(`${name}-${size}-${theme}.png`, {
            fullPage: true,
          });
        });
      }

      test('similarity map', async ({ page }) => {
        await start(page, theme, '/users');
        await signIn(page);
        await page
          .getByRole('button', { name: 'Map of similar people' })
          .click();
        await expect(page.getByRole('img', { name: /^Map of/ })).toBeVisible();
        // Drawn by whichever graphics card there is, so what is compared is
        // everything around the dots.
        await expect(page).toHaveScreenshot(`map-${size}-${theme}.png`, {
          mask: [page.getByRole('img', { name: /^Map of/ })],
        });
      });

      test('who invited whom', async ({ page }) => {
        await start(page, theme, '/users');
        await signIn(page);
        await page.getByRole('button', { name: 'Who invited whom' }).click();
        await page.getByRole('button', { name: 'Aisha Tan' }).click();
        await expect(
          page.getByRole('heading', { name: 'Invited by Aisha Tan' }),
        ).toBeVisible();
        await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
        await expect(page).toHaveScreenshot(`invitations-${size}-${theme}.png`);
      });

      test('a file of figures', async ({ page }) => {
        await start(page, theme, '/analytics');
        await signIn(page);
        await page.getByRole('button', { name: 'Make the file' }).click();
        await expect(page.getByRole('link', { name: 'Download' })).toBeVisible({
          timeout: 30_000,
        });
        await page.mouse.move(0, 0);
        await expect(
          page.locator('section', { hasText: 'Take the figures with you' }),
        ).toHaveScreenshot(`export-${size}-${theme}.png`);
      });

      test('one ledger', async ({ page }) => {
        await start(page, theme, '/points');
        await signIn(page);
        await page.getByText('viewer@example.com').click();
        await expect(page.getByText('Welcome gift')).toBeVisible();
        await expect(page).toHaveScreenshot(`ledger-${size}-${theme}.png`, {
          fullPage: true,
        });
      });

      test('dialog, menu and toast', async ({ page }) => {
        await start(page, theme, '/users');
        await signIn(page);
        await page.getByRole('button', { name: 'Add user' }).click();
        await page.getByTestId('user-name').fill('New Person');
        await page.getByRole('button', { name: 'Create' }).click();
        await expect(page).toHaveScreenshot(`dialog-${size}-${theme}.png`);
        await page.getByTestId('user-email').fill('new@example.com');
        await page.getByTestId('user-password').fill('Password123!');
        await page.getByTestId('user-age').fill('30');
        await page.getByRole('button', { name: 'Create' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await page
          .getByRole('button', { name: /language/i })
          .locator('visible=true')
          .click();
        await expect(page).toHaveScreenshot(`toast-menu-${size}-${theme}.png`);
      });
    });
  }
}
