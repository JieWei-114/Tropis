import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin, freshUser } from './helpers';

function rowFor(page: Page, email: string) {
  return page.getByRole('row', { name: new RegExp(email) });
}

/**
 * Searches, and waits for its answer: until then the table shows the directory,
 * and a row found there is gone again a moment later.
 */
async function searchFor(page: Page, name: string) {
  const search = page.getByPlaceholder(/Search by name or email/);
  await search.fill('');
  await expect(page).not.toHaveURL(/[?&]q=/);
  await search.fill(name);
  await expect(page).toHaveURL(new RegExp(`[?&]q=${name}`));
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
}

test.describe('users CRUD', () => {
  test('create, search, edit, delete a user via the UI', async ({ page }) => {
    await loginAsAdmin(page);
    const subject = freshUser('crud');

    // ── Create via modal ──────────────────────────────────────────
    await page.getByRole('button', { name: 'Add user' }).click();
    const modal = page.locator('.modal');
    await expect(
      modal.getByRole('heading', { name: 'New user' }),
    ).toBeVisible();
    await modal.getByTestId('user-name').fill(subject.name);
    await modal.getByTestId('user-email').fill(subject.email);
    await modal.getByTestId('user-password').fill(subject.password);
    // Without an age, which is optional: the form must take it back that way.
    await modal.getByRole('button', { name: 'Create' }).click();
    await expect(modal).toHaveCount(0, { timeout: 20_000 });

    // ── Find it via search ────────────────────────────────────────
    // The table starts with the first 20 people and grows with "Load more",
    // so a new user is not reliably in it. Search finds them wherever they
    // are; Elasticsearch can take a moment to index, so poll generously.
    await expect(async () => {
      await searchFor(page, subject.name);
      await expect(rowFor(page, subject.email)).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 60_000, intervals: [3_000] });

    // ── Edit (staying inside the filtered view) ───────────────────
    const newName = `${subject.name}-edited`;
    await rowFor(page, subject.email)
      .getByRole('button', { name: 'Edit' })
      .click();
    await expect(
      modal.getByRole('heading', { name: 'Edit user' }),
    ).toBeVisible();
    await modal.getByTestId('user-name').fill(newName);
    await modal.getByRole('button', { name: 'Save changes' }).click();
    await expect(modal).toHaveCount(0, { timeout: 20_000 });
    // The filtered view is served by Elasticsearch, which reindexes
    // asynchronously — re-run the query until the rename shows up.
    await expect(async () => {
      await searchFor(page, subject.name);
      await expect(rowFor(page, subject.email)).toContainText(newName, {
        timeout: 5_000,
      });
    }).toPass({ timeout: 60_000, intervals: [3_000] });

    // ── Delete (with inline confirm) ──────────────────────────────
    const row = rowFor(page, subject.email);
    await row.getByRole('button', { name: 'Delete' }).click();
    // An armed button ignores the second half of a double click.
    await page.waitForTimeout(600);
    await row.getByRole('button', { name: 'Confirm' }).click();
    // Same reindex lag on the way out — poll until the row is gone.
    await expect(async () => {
      await searchFor(page, subject.name);
      await expect(rowFor(page, subject.email)).toHaveCount(0, {
        timeout: 5_000,
      });
    }).toPass({ timeout: 60_000, intervals: [3_000] });
  });

  test('the signed-in admin shows as online', async ({ page }) => {
    await loginAsAdmin(page);
    await page
      .getByPlaceholder(/Search by name or email/)
      .fill('admin@example.com');
    await expect(
      rowFor(page, 'admin@example.com').getByRole('img', { name: 'Online' }),
    ).toBeVisible({ timeout: 20_000 });
  });
});
