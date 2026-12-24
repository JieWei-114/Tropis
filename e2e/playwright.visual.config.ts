import { defineConfig, devices } from '@playwright/test';

/**
 * Screenshots of every screen, compared with the committed ones
 * (visual/screens.spec.ts-snapshots/). The console runs on the backend in the
 * page (`dev:mock`), so nothing else has to be up.
 *
 * Text is drawn differently by every system, so the pictures are made and
 * compared in one place, Playwright's own container (visual/run.sh, and the
 * same image in CI): `make test-visual`, or `make test-visual UPDATE=1` after
 * a change that was meant.
 */
export default defineConfig({
  testDir: './visual',
  outputDir: './test-results-visual',
  fullyParallel: true,
  workers: 3,
  timeout: 60_000,
  reporter: [
    ['html', { outputFolder: 'report-visual', open: 'never' }],
    ['list'],
  ],
  snapshotPathTemplate: '{testDir}/{testFileName}-snapshots/{arg}{ext}',
  expect: {
    // Pictures come from one browser build, so almost nothing may differ. A
    // share of the picture hid real changes: 0.2% of a page is a new link.
    toHaveScreenshot: { maxDiffPixels: 50, animations: 'disabled' },
  },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:5199',
    // The browser of visual/run.sh; it reaches this machine's localhost.
    connectOptions: process.env.VISUAL_BROWSER
      ? { wsEndpoint: process.env.VISUAL_BROWSER, exposeNetwork: '<loopback>' }
      : undefined,
    contextOptions: { reducedMotion: 'reduce' },
    timezoneId: 'UTC',
    locale: 'en-GB',
  },
  webServer: {
    command: 'pnpm --filter @tropis/helm dev:mock --port 5199 --strictPort',
    url: 'http://localhost:5199',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
