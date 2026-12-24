/**
 * Fails when what a first visit downloads outgrows its budget: the entry, the
 * chunks it needs at once, and the stylesheet, gzipped as nginx sends them.
 * Pages and native plugins load later and have no share in it.
 *
 *   pnpm build && node scripts/check-bundle-size.mjs
 *
 * Over budget: find what came in (a static import of something one page needs,
 * a library that replaced a smaller one). Raise a budget only for something
 * every visitor needs at once.
 */
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BUDGET_KB = { js: 210, css: 9 };

const dist = new URL('../dist/', import.meta.url);
const read = (path) => readFileSync(new URL(path, dist));
const html = read('index.html').toString();

/** Every module the entry reaches without `import()`. */
function staticImports(path, seen = new Set()) {
  if (seen.has(path)) return seen;
  seen.add(path);
  const code = read(path).toString();
  for (const [, file] of code.matchAll(
    /(?:\bfrom|\bimport)\s*["']\.\/([\w.-]+\.js)["']/g,
  )) {
    staticImports(`assets/${file}`, seen);
  }
  return seen;
}

const files = {
  js: [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].flatMap(
    ([, path]) => [...staticImports(path)],
  ),
  css: [...html.matchAll(/href="\/(assets\/[^"]+\.css)"/g)].map(([, p]) => p),
};

let over = false;
for (const [kind, budget] of Object.entries(BUDGET_KB)) {
  const unique = [...new Set(files[kind])];
  if (unique.length === 0) throw new Error(`no ${kind} found in index.html`);
  const kb =
    unique.reduce((sum, path) => sum + gzipSync(read(path)).length, 0) / 1000;
  const ok = kb <= budget;
  over ||= !ok;
  console.log(
    `${ok ? 'ok  ' : 'OVER'} ${kind}: ${kb.toFixed(1)} kB gzipped, budget ${budget} kB (${unique.length} files)`,
  );
}
process.exit(over ? 1 : 0);
