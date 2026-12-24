/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

/** The version everything in the repository is released under. */
const { version } = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
) as { version: string };

/** The build-time endpoints src/lib/env.ts reads. */
const ENDPOINT_KEYS = [
  'VITE_API_BASE_URL',
  'VITE_RPC_URL',
  'VITE_ADMIN_RPC_URL',
  'VITE_WS_URL',
  'VITE_SITE_URL',
  'VITE_TENANT_ID',
];

/**
 * A release must name its endpoints. src/lib/env.ts falls back to the local
 * dev stack, which serves `vite dev` and the builds that only run tests, but
 * a shipped app built that way talks to localhost and signs in to `dev`. The
 * web image gets them when it starts; the shells build here: a Tauri
 * release (Tauri sets TAURI_ENV_DEBUG=false) and a mobile build
 * (`build:release`, TROPIS_RELEASE=1). Values come from the environment or
 * a `.env` file, the way Vite reads them.
 */
function requireReleaseEndpoints(): Plugin {
  return {
    name: 'tropis-release-endpoints',
    apply: 'build',
    configResolved(config) {
      const release =
        process.env.TAURI_ENV_DEBUG === 'false' ||
        process.env.TROPIS_RELEASE === '1';
      if (!release) return;
      const env = config.env as Record<string, string | undefined>;
      const missing = ENDPOINT_KEYS.filter((key) => !env[key]?.trim());
      if (missing.length > 0) {
        throw new Error(
          `A release build needs ${missing.join(', ')}: set them in the environment or apps/frontend/helm/.env (docs/deployment.md#build-time-endpoints)`,
        );
      }
    },
  };
}

/**
 * `vite dev --mode mock` (pnpm dev:mock): the console against a backend that
 * runs in the page (src/mock/start.ts). A script of its own before the app's,
 * so no other build knows the mock.
 */
function mockBackend(): Plugin {
  let mock = false;
  return {
    name: 'tropis-mock-backend',
    configResolved(config) {
      mock = config.mode === 'mock';
    },
    transformIndexHtml: {
      order: 'pre',
      handler: () =>
        mock
          ? [
              {
                tag: 'script',
                attrs: { type: 'module', src: '/src/mock/start.ts' },
                injectTo: 'head',
              },
            ]
          : [],
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(version) },
  plugins: [
    mockBackend(),
    requireReleaseEndpoints(),
    // The compiler memoizes components and hooks at build time, so a render
    // costs what changed; useMemo and useCallback are for the identity of a
    // value an effect depends on, not for speed.
    react({ babel: { plugins: ['babel-plugin-react-compiler'] } }),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // The way out of a broken service worker (docs/runbooks.md#broken-service-worker):
      // a build with PWA_SELF_DESTROY=true ships a worker that unregisters
      // itself and drops its caches, so every browser that loads it goes back
      // to plain network loads; the next normal build registers a fresh one.
      selfDestroying: process.env.PWA_SELF_DESTROY === 'true',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Tropis',
        short_name: 'Tropis',
        description:
          'See what happens in your product, and look after its people.',
        theme_color: '#f2ecdf',
        background_color: '#f2ecdf',
        display: 'standalone',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Offline app shell: precache all built assets…
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
        // …except the endpoints, which belong to the environment, not the build.
        globIgnores: ['config.js'],
        // …but never cache API responses: they are per-user and carry
        // credentials, so a cached copy could be served to the next user of
        // the device. The RPC and REST calls always go to the network.
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
          },
          {
            urlPattern: ({ url }) => url.pathname === '/config.js',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'runtime-config', // kept by src/lib/caches.ts
              networkTimeoutSeconds: 3,
            },
          },
        ],
        // Drop precaches of older builds. Runtime caches (the former
        // 'api-cache') are deleted on start-up and on logout
        // (src/lib/caches.ts).
        cleanupOutdatedCaches: true,
        // SPA navigation fallback must never swallow API routes.
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
  ],
  build: {
    // The browsers the console supports, which is what Tailwind 4's CSS needs
    // (cascade layers, @property, color-mix): a lower target would only add
    // code for browsers that cannot show the styles.
    target: ['chrome111', 'edge111', 'firefox128', 'safari16.4'],
    // Let Vite/Rollup decide chunking — it splits vendor code safely and
    // preserves React's load order. (A hand-rolled manualChunks that isolated
    // React broke it at runtime: "Cannot read 'createContext' of undefined".)
    // What a visitor downloads has a budget (scripts/check-bundle-size.mjs),
    // which CI enforces; Vite's own warning looks at one chunk, uncompressed.
    chunkSizeWarningLimit: Infinity,
    // Written next to the bundle but not named in it. The image leaves them
    // out (Dockerfile); `make symbolicate` turns a reported stack back into
    // source lines with them.
    sourcemap: 'hidden',
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Consume @tropis/shared from TypeScript source — its published entry is CJS
      // (__exportStar re-exports) which Rollup can't statically analyse.
      '@tropis/shared': fileURLToPath(
        new URL('../../../packages/shared/src/index.ts', import.meta.url),
      ),
      // The SDK's error handling reads the catalog; same reason as above.
      '@tropis/contracts-errors': fileURLToPath(
        new URL(
          '../../../packages/contracts-errors/src/index.ts',
          import.meta.url,
        ),
      ),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/setupTests.ts',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      exclude: ['node_modules/', 'dist/', 'vite.config.ts'],
    },
  },
});
