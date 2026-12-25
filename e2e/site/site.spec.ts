import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';

const PAGES = ['/', '/pricing', '/changelog', '/status'];

test.beforeEach(({ context }) =>
  context.route('**/otlp/**', (route) => route.fulfill({ json: {} })),
);

for (const prefix of ['', '/zh']) {
  test(`every page fits, reads and has no errors (${prefix || 'English'})`, async ({
    page,
  }) => {
    // A script the policy blocks says so here, on a page that looks right.
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));

    for (const path of PAGES) {
      await page.goto(prefix + path || '/', { waitUntil: 'networkidle' });

      await expect(page.locator('html')).toHaveAttribute(
        'lang',
        prefix ? /^zh/ : 'en',
      );
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      const wider = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      expect.soft(wider, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect
        .soft(
          violations.map((v) => v.id),
          path,
        )
        .toEqual([]);
    }
    expect(errors).toEqual([]);
  });
}

test('the other language shows the same page, and comes back', async ({
  page,
}) => {
  await page.goto('/pricing');
  await page.getByRole('link', { name: '中文' }).click();
  await expect(page).toHaveURL(/\/zh\/pricing$/);
  await page.getByRole('link', { name: 'English' }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('a poll answer that could not be sent keeps the choice', async ({
  page,
}) => {
  await page.goto('/changelog');
  const choice = page.getByRole('radio').first();
  await choice.check();
  await page.getByRole('button', { name: 'Send my answer' }).click();
  await expect(page.getByText('That did not work')).toBeVisible();
  await expect(choice).toBeChecked();
});

test('a page reports its speed and its errors, and nothing of the visitor', async ({
  page,
}) => {
  for (const [path, reported] of [
    ['/?email=alice@example.com', '/'],
    ['/zh/changelog', '/changelog'],
  ] as const) {
    const sent: string[] = [];
    await page.route('**/otlp/v1/logs', (route) => {
      sent.push(route.request().postData() ?? '');
      return route.fulfill({ json: {} });
    });
    await page.goto(path, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error('no user alice@example.com');
      });
    });
    await page.getByRole('heading', { level: 1 }).click();

    // Leaving the page, which is when the rest is sent; a test sees no request
    // of a page that is really gone.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    });

    await expect
      .poll(() => sent.join())
      .toContain('"key":"metric","value":{"stringValue":"LCP"}');
    const all = sent.join();
    expect(all).toContain('"tropis-harbor"');
    expect(all).toContain('"site.page"');
    expect(all).toContain('"Error (uncaught)"');
    expect(all).toContain('"page.first_error"');
    expect(all).toContain(`"url.path","value":{"stringValue":"${reported}"}`);
    expect(all).not.toContain('alice');
  }
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the pages read the same, and the poll is still a form', async ({
    page,
  }) => {
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    }
    await page.goto('/changelog');
    await page.getByRole('radio').first().check();
    await page.getByRole('button', { name: 'Send my answer' }).click();
    await expect(page.getByText('That did not work')).toBeVisible();
  });
});
