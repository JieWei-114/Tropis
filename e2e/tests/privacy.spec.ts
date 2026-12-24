import { test, expect, type Page } from '@playwright/test';

// A first visit: nobody was asked yet.
test.use({ storageState: { cookies: [], origins: [] } });

const trackingIds = (page: Page) =>
  page.evaluate(() => [
    localStorage.getItem('trk_anon_id'),
    sessionStorage.getItem('trk_session'),
  ]);

test('nothing is recorded before consent, nor after it is withdrawn', async ({
  page,
}) => {
  const batches: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/track')) batches.push(r.postData() ?? '');
  });

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Allow' })).toBeVisible();
  // Longer than the tracker's flush interval (5 s).
  await page.waitForTimeout(6_000);
  expect(batches).toEqual([]);
  expect(await trackingIds(page)).toEqual([null, null]);

  const accepted = page.waitForResponse((r) =>
    r.url().includes('/api/v1/track'),
  );
  await page.getByRole('button', { name: 'Allow' }).click();
  expect((await accepted).status()).toBe(202);
  expect(batches.join()).toContain('page.view');
  expect((await trackingIds(page))[0]).not.toBeNull();

  await page.getByRole('button', { name: 'Privacy choices' }).click();
  await page.getByRole('button', { name: 'Decline' }).click();
  expect(await trackingIds(page)).toEqual([null, null]);
  const before = batches.length;
  await page.reload(); // a page view, had it been allowed
  await expect(page.getByRole('button', { name: 'Register' })).toBeVisible();
  await page.waitForTimeout(6_000);
  expect(batches.slice(before)).toEqual([]);
  expect(await trackingIds(page)).toEqual([null, null]);
  await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0);
});

// The question lay over the button, and the page had nothing to scroll.
test('the privacy question leaves the sign-in form usable on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 667 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible();

  await page
    .getByRole('button', { name: 'Sign in' })
    .last()
    .click({ trial: true });
});
