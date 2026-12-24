import { defineConfig } from 'tsup';

const PRIVATE = ['@tropis/shared', '@tropis/contracts-errors'];

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    realtime: 'src/realtime/index.ts',
    tracking: 'src/tracking/index.ts',
    server: 'src/server/index.ts',
  },
  format: ['esm'],
  // Private workspace packages: the published SDK carries what it uses from
  // them inside both the JS bundle (noExternal) and the declarations
  // (dts.resolve), so dist/ never imports them.
  dts: {
    resolve: PRIVATE,
    compilerOptions: {
      baseUrl: '.',
      lib: ['ES2022', 'DOM', 'DOM.Iterable'],
      paths: {
        '@tropis/shared': ['../shared/src/index.ts'],
        '@tropis/contracts-errors': ['../contracts-errors/src/index.ts'],
      },
    },
  },
  sourcemap: true,
  clean: true,
  outDir: 'dist',
  noExternal: PRIVATE,
});
