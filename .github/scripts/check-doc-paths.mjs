// Fails when a document names a file or directory that does not exist.
// Every `backticked` token in AGENTS.md, docs/*.md and the READMEs that looks
// like a path with at least two segments must be a path in the repository,
// or the end of one: docs often write a path relative to the module they
// describe (`adapters/opa-wasm/opa-wasm-policy.adapter.ts`), so any file or directory
// ending with it counts. One-segment names (`constants/`) are conventions,
// not paths, and patterns (*, <name>, {a,b}), URLs, absolute paths and build
// outputs (dist/, target/, coverage/, a generated native project) are
// skipped. A worked example of files to create goes between
// `<!-- doc-paths: example ... -->` and `<!-- /doc-paths -->`. A path
// starting with ./ or ../ is resolved from the document's own directory.
// Run in CI; `node .github/scripts/check-doc-paths.mjs` locally.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard'],
  { cwd: root, encoding: 'utf8' },
)
  .split('\n')
  .filter(Boolean)
  .filter((f) => existsSync(join(root, f)));

// Every file and every directory, each as `/path` (directories with a
// trailing slash), so a suffix test is one `endsWith` per candidate.
const known = new Set();
for (const f of files) {
  known.add(`/${f}`);
  const parts = f.split('/');
  for (let i = 1; i < parts.length; i++) {
    known.add(`/${parts.slice(0, i).join('/')}/`);
  }
}
const all = [...known];
const exists = (path) => {
  const wanted = `/${path.replace(/^\.\//, '')}`;
  return all.some((k) => k.endsWith(wanted));
};

// A path: two segments or more, ending in a file extension or a slash.
const PATH =
  /^\.?\.?\/?[A-Za-z0-9_.@-]+(\/[A-Za-z0-9_.@[\]-]+)+(\/|\.[A-Za-z0-9]+)$/;

// Produced by a build, a test run or a native toolchain, never committed.
const GENERATED = /(^|\/)(dist|target|coverage|backups|ios|android)\/|\/gen\//;

const docs = files.filter(
  (f) =>
    f === 'AGENTS.md' ||
    (f.startsWith('docs/') && f.endsWith('.md')) ||
    f.endsWith('/README.md'),
);

const problems = [];
let checked = 0;
for (const doc of docs) {
  const text = readFileSync(join(root, doc), 'utf8').replace(
    /<!-- doc-paths: example[\s\S]*?<!-- \/doc-paths -->/g,
    '',
  );
  for (const [, token] of text.matchAll(/`([^`\s]+)`/g)) {
    if (/[*<>{}$]|:\/\/|^\/|^~/.test(token)) continue;
    const path = token.replace(/:\d+(-\d+)?$/, '').replace(/#.*$/, '');
    if (!PATH.test(path)) continue;
    if (GENERATED.test(path) || path.endsWith('.app')) continue;
    checked++;
    const ok = /^\.\.?\//.test(path)
      ? existsSync(join(root, normalize(join(dirname(doc), path))))
      : exists(path);
    if (!ok) problems.push(`${doc}: \`${token}\``);
  }
}
if (problems.length) {
  console.error(
    `${problems.length} path(s) named in the docs do not exist:\n${problems.join('\n')}`,
  );
  process.exit(1);
}
console.log(`${checked} paths named in the docs, all present`);
