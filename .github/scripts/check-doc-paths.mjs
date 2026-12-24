// Fails when a document names a file, a directory or a heading that does not
// exist.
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
// A Markdown link must lead to a file, and its #anchor to a heading there.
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

// GitHub's anchors of a document's headings: lower case, punctuation dropped,
// spaces to hyphens, and -1, -2 … for a heading that repeats.
const anchorsOf = new Map();
function anchors(doc) {
  if (anchorsOf.has(doc)) return anchorsOf.get(doc);
  const found = new Set();
  const seen = new Map();
  const text = readFileSync(join(root, doc), 'utf8').replace(
    /^(`{3,}|~{3,})[\s\S]*?^\1/gm,
    '',
  );
  for (const [, heading] of text.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)) {
    const slug = heading
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const times = seen.get(slug) ?? 0;
    seen.set(slug, times + 1);
    found.add(times ? `${slug}-${times}` : slug);
  }
  anchorsOf.set(doc, found);
  return found;
}

const problems = [];
let links = 0;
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
  const prose = text
    .replace(/^(`{3,}|~{3,})[\s\S]*?^\1/gm, '')
    .replace(/`[^`\n]*`/g, '');
  for (const [, link] of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/.test(link)) continue;
    links++;
    const [path, anchor] = link.split('#');
    const target = path ? normalize(join(dirname(doc), path)) : doc;
    if (!existsSync(join(root, target))) problems.push(`${doc}: (${link})`);
    else if (anchor && target.endsWith('.md') && !anchors(target).has(anchor)) {
      problems.push(`${doc}: (${link}) has no such heading`);
    }
  }
}
if (problems.length) {
  console.error(
    `${problems.length} path(s) or link(s) in the docs lead nowhere:\n${problems.join('\n')}`,
  );
  process.exit(1);
}
console.log(`${checked} paths and ${links} links in the docs, all present`);
