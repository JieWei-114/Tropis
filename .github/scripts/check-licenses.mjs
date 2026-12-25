// Fails when a production dependency of any workspace has a licence that is not
// on the list below, so a new licence is somebody's decision. What is refused by
// not being there is copyleft (GPL, AGPL): it would bind the product's own code.
// Run in CI (Dependency license check); `node .github/scripts/check-licenses.mjs`
// locally, after `pnpm install`. Rust has the same in deny.toml.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ALLOWED = new Set([
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BlueOak-1.0.0',
  'CC-BY-3.0',
  'CC-BY-4.0',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MIT-0',
  'Python-2.0',
  'Unlicense',
]);

// One package and one licence each; anything else about it is judged as usual.
const EXCEPTIONS = [
  {
    // libvips, which sharp (next/image) loads as a shared library of its own:
    // LGPL asks no more of a program that only links to it.
    package: /^@img\/sharp-/,
    license: 'LGPL-3.0-or-later',
  },
  // Their package.json names none; the text in the package does.
  { package: /^pause$/, license: 'Unknown' }, // MIT (Readme.md)
  { package: /^unionfs$/, license: 'Unknown' }, // Unlicense (LICENSE)
];

/** Whether an SPDX expression can be met with `allowed` licences only. */
export function satisfies(expression, allowed) {
  // A name may hold spaces ("Apache-2.0 WITH LLVM-exception", "Public Domain").
  const tokens = expression
    .split(/([()]|\s+(?:AND|OR)\s+)/)
    .map((token) => token.trim())
    .filter(Boolean);
  let at = 0;
  // AND binds tighter than OR. Both sides are always read, to stay in step.
  const any = () => {
    let ok = all();
    while (tokens[at] === 'OR') {
      at++;
      ok = all() || ok;
    }
    return ok;
  };
  const all = () => {
    let ok = one();
    while (tokens[at] === 'AND') {
      at++;
      ok = one() && ok;
    }
    return ok;
  };
  const one = () => {
    if (tokens[at] !== '(') return allowed(tokens[at++]);
    at++;
    const ok = any();
    return tokens[at++] === ')' && ok;
  };
  const ok = any();
  return ok && at === tokens.length; // what cannot be read is refused
}

/** What is wrong with the answer of `pnpm licenses list --json`. */
export function problems(listing) {
  return Object.entries(listing).flatMap(([license, packages]) =>
    packages
      .filter(
        ({ name }) =>
          !satisfies(
            license,
            (id) =>
              ALLOWED.has(id) ||
              EXCEPTIONS.some((e) => e.license === id && e.package.test(name)),
          ),
      )
      .map(
        ({ name, versions }) => `${name}@${versions.join(', ')}: ${license}`,
      ),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const listing = JSON.parse(
    execFileSync('pnpm', ['licenses', 'list', '-r', '--prod', '--json'], {
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  const count = Object.values(listing).flat().length;
  const found = problems(listing);
  if (found.length || count === 0) {
    console.error(
      found.length
        ? `Licences that are not on the list of check-licenses.mjs:\n${found.join('\n')}`
        : 'pnpm lists no dependency at all',
    );
    process.exit(1);
  }
  console.log(
    `${count} production dependencies, each with a licence we accept`,
  );
}
