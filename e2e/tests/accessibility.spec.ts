import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers';

/**
 * axe on every page in both themes, against WCAG 2.2 AA. It reads the page as
 * rendered, so it sees what the palette's own test cannot: which colour ended
 * up on which ground, a control nobody named, a heading level skipped.
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function violations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(WCAG)
    .analyze();
  return violations.flatMap((v) =>
    v.nodes.map((n) => `${v.id}: ${n.target.join(' ')} — ${n.failureSummary}`),
  );
}

const setTheme = (page: Page, theme: string) =>
  page.addInitScript((t) => localStorage.setItem('theme', t), theme);

for (const theme of ['light', 'dark']) {
  test.describe(`accessibility, ${theme} theme`, () => {
    test.use({ contextOptions: { reducedMotion: 'reduce' } });
    test.beforeEach(({ page }) => setTheme(page, theme));

    test('sign-in, register and the privacy question', async ({ page }) => {
      await page.goto('/');
      await page.getByRole('button', { name: 'Privacy choices' }).click();
      await expect(page.getByRole('button', { name: 'Allow' })).toBeVisible();
      expect(await violations(page)).toEqual([]);
      await page.getByRole('button', { name: 'Decline' }).click();
      await page.getByRole('button', { name: 'Register' }).click();
      expect(await violations(page)).toEqual([]);
    });

    test('every page', async ({ page }) => {
      test.setTimeout(120_000);
      await loginAsAdmin(page);
      for (const path of [
        '/analytics',
        '/events',
        '/users',
        '/points',
        '/operations',
        '/stack',
      ]) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        // Not while it loads: that would check skeletons and greyed-out buttons.
        await expect(page.getByText(/^(Loading|Checking)…$/)).toHaveCount(0);
        expect.soft(await violations(page), path).toEqual([]);
      }
    });
  });
}
