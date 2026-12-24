import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Same conventions as apps/frontend/helm: jsdom + Testing Library, run with
// `vitest run`. Harbor has no vite build (Next owns that), so this config
// exists purely for the test runner and mirrors the `@/*` tsconfig alias.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@tropis/shared': fileURLToPath(
        new URL('../../../packages/shared/src/index.ts', import.meta.url),
      ),
      '@': fileURLToPath(new URL('./', import.meta.url)),
      // Next's own check that a server file is in no browser bundle.
      'server-only': fileURLToPath(
        new URL('./node_modules/server-only/empty.js', import.meta.url),
      ),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './setupTests.ts',
    include: ['**/__tests__/**/*.test.{ts,tsx}'],
    exclude: ['node_modules/**', '.next/**', 'e2e/**'],
  },
});
