import { defineConfig, devices } from '@playwright/test';

/**
 * The public site (harbor) as it is deployed, in a real browser: build it
 * first (`pnpm --filter @tropis/harbor build`). What check-served.mjs cannot
 * see is whether the scripts it lets through really run. No backend: the site
 * has to be readable without one.
 */
const site = '../apps/frontend/harbor';
const served = `${site}/.next/standalone/apps/frontend/harbor`;

export default defineConfig({
  testDir: './site',
  outputDir: './test-results-site',
  timeout: 30_000,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { baseURL: 'http://127.0.0.1:4098' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    // The image puts these two beside the server as well (its Dockerfile).
    command: `mkdir -p ${served}/.next/static ${served}/public && cp -R ${site}/.next/static/. ${served}/.next/static && cp -R ${site}/public/. ${served}/public && exec node ${served}/server.js`,
    url: 'http://127.0.0.1:4098/api/livez',
    stderr: 'ignore', // it logs each of the unanswered calls below
    env: {
      NODE_ENV: 'production',
      // As in the image. With 127.0.0.1 Next takes its own rewrites for another
      // host's, and every page redirects to itself.
      HOSTNAME: '0.0.0.0',
      PORT: '4098',
      SITE_URL: 'http://127.0.0.1:4098',
      CONSOLE_URL: 'https://console.example',
      // Nothing listens on port 9, so whatever is asked for stays unanswered.
      BACKEND_URL: 'http://127.0.0.1:9',
      // The collector: the specs answer for it.
      OTLP_BROWSER_URL: 'http://127.0.0.1:4098/otlp',
      TRACK_API_KEY_ID: 'e2e',
      TRACK_API_SECRET: 'e2e',
      RELEASES_URL: 'http://127.0.0.1:9/releases',
    },
  },
});
