import { build } from 'esbuild';
import { cp, readdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { basename, dirname, join } from 'node:path';

/**
 * One bundle per role: dist/<role>/main.js, built from the tsc output in
 * dist/ (tsc emits the decorator metadata Nest DI needs, which esbuild
 * cannot). Each bundle holds only the source its root module reaches;
 * packages stay external and come from node_modules; dist/<role>/packages.json
 * names those the role loads, and its image has no others
 * (scripts/prune-modules.mjs).
 */
const ROLES = Object.keys(
  JSON.parse(readFileSync(new URL('./roles.json', import.meta.url), 'utf8'))
    .roles,
);

/**
 * Temporal loads workflow definitions by path (require.resolve next to the
 * code that registers them) and bundles them itself, so every
 * `*.workflow.js` and the trace interceptors ship as files beside the worker
 * bundle, under their own base name.
 */
async function workflowEntries(dir = 'dist') {
  const entries = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (dir === 'dist' && ROLES.includes(entry.name)) continue;
      Object.assign(entries, await workflowEntries(path));
    } else if (entry.name.endsWith('.workflow.js')) {
      const name = basename(entry.name, '.js');
      if (entries[name]) throw new Error(`Two workflow files named ${name}`);
      entries[name] = path;
    }
  }
  return entries;
}

/**
 * The migrations of every owner (<owner>/migrations/<store>/), brought together
 * beside the migrate bundle, which reads them by path
 * (infrastructure/migrations/migration-files.ts).
 */
async function migrationFiles(root, store, extension) {
  return (
    (await readdir(root, { recursive: true }))
      .filter((path) => path.endsWith(extension))
      .filter((path) => dirname(path).endsWith(join('migrations', store)))
      // Not what an earlier build put together.
      .filter((path) => !path.startsWith('migrate'))
      .map((path) => join(root, path))
  );
}

const mongoSteps = (await migrationFiles('dist', 'mongo', '.js')).map(
  (path) => [`migrations/mongo/${basename(path, '.js')}`, path],
);

const EXTRA_ENTRIES = {
  migrate: Object.fromEntries(mongoSteps),
  worker: {
    ...(await workflowEntries()),
    'temporal-interceptors':
      'dist/infrastructure/workflow/adapters/temporal/temporal-interceptors.js',
  },
};

for (const role of ROLES) {
  const outdir = `dist/${role}`;
  await rm(outdir, { recursive: true, force: true });
  const { metafile } = await build({
    entryPoints: {
      main: `dist/roles/${role}/main.js`,
      ...(EXTRA_ENTRIES[role] ?? {}),
    },
    outdir,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    packages: 'external',
    // Loaded by path at runtime (require.resolve), from the files above.
    external: ['./*.workflow', './temporal-interceptors'],
    keepNames: true,
    sourcemap: true,
    logLevel: 'warning',
    metafile: true,
  });
  if (role === 'migrate') {
    for (const [store, extension] of [
      ['clickhouse', '.sql'],
      ['postgres', '.js'],
      ['neo4j', '.cypher'],
    ]) {
      for (const path of await migrationFiles('src', store, extension)) {
        await cp(path, `${outdir}/migrations/${store}/${basename(path)}`);
      }
    }
  }
  const packages = Object.values(metafile.outputs)
    .flatMap((output) => output.imports)
    .filter(({ external, path }) => external && !/^\.|^node:/.test(path))
    .map(({ path }) => /^(@[^/]+\/)?[^/]+/.exec(path)[0])
    .filter((name) => !isBuiltin(name));
  await writeFile(
    `${outdir}/packages.json`,
    JSON.stringify([...new Set(packages)].sort(), null, 2),
  );
}
