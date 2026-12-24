// Leaves in a pnpm install only what some packages of one workspace project
// need: used while a role's image is built (Dockerfile), after an install from
// the lockfile, so the versions are the tested ones.
//
//   node prune-modules.mjs <workspace root> <project dir> packages.json
//
// pnpm keeps each package once, in node_modules/.pnpm/<name@version>/, with
// links to its dependencies beside it. So what a package needs is what can be
// reached over those links, and the rest can go.
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';

const [rootArg, project, listFile] = process.argv.slice(2);
const root = realpathSync(resolve(rootArg));
const store = join(root, 'node_modules/.pnpm');
const wanted = JSON.parse(readFileSync(listFile, 'utf8'));

/** The packages in a node_modules directory, scoped ones too. */
function entries(modules) {
  if (!existsSync(modules)) return [];
  return readdirSync(modules)
    .filter((name) => !name.startsWith('.'))
    .flatMap((name) =>
      name.startsWith('@')
        ? readdirSync(join(modules, name)).map((n) => join(modules, name, n))
        : [join(modules, name)],
    );
}

const kept = new Set();
function keep(link) {
  const target = realpathSync(link);
  if (kept.has(target)) return;
  kept.add(target);
  // In the store the dependencies are the package's neighbours; those of a
  // workspace package are in a node_modules of its own.
  const neighbours = target.startsWith(store + sep)
    ? join(
        target.slice(0, target.indexOf(sep, store.length + 1)),
        'node_modules',
      )
    : join(target, 'node_modules');
  entries(neighbours).forEach(keep);
}

const modules = join(root, project, 'node_modules');
for (const name of wanted) keep(join(modules, name));

const keptDirs = new Set(
  [...kept]
    .filter((path) => path.startsWith(store + sep))
    .map((path) => path.slice(store.length + 1).split(sep)[0]),
);
let removed = 0;
for (const dir of readdirSync(store)) {
  if (dir === 'node_modules' || keptDirs.has(dir)) continue;
  if (!lstatSync(join(store, dir)).isDirectory()) continue;
  rmSync(join(store, dir), { recursive: true });
  removed += 1;
}

// Links that lead nowhere now: the project's, the root's, and those pnpm
// hoists for packages that use what they do not declare.
for (const dir of [
  modules,
  join(root, 'node_modules'),
  join(store, 'node_modules'),
]) {
  for (const link of entries(dir)) {
    if (!existsSync(link)) rmSync(link, { force: true });
  }
}
for (const name of wanted) realpathSync(join(modules, name));
console.log(`${keptDirs.size} packages kept, ${removed} removed`);
