// Fails when an RPC is named with a synonym of an AIP standard method verb.
// Standard methods have one name each (AIP-131..135): Get, List, Create,
// Update, Delete; a FindUser, a FetchUsers or a RemoveUser is the same
// operation under a name clients and tools do not recognise. Custom verbs
// (Login, Search, ComputeSignature: AIP-136) are fine. buf lint has no rule
// for this, hence this check. Run in CI (Proto job);
// `node .github/scripts/check-rpc-names.mjs` locally.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const protoDir = join(root, 'proto');

// Synonym → the standard verb to use instead.
const SYNONYMS = {
  Find: 'Get or List',
  Fetch: 'Get or List',
  Retrieve: 'Get or List',
  Read: 'Get or List',
  Query: 'List (with a filter) or a custom verb such as Search',
  Remove: 'Delete',
  Erase: 'Delete',
  Add: 'Create',
  Insert: 'Create',
  New: 'Create',
  Edit: 'Update',
  Modify: 'Update',
  Patch: 'Update (with an update_mask)',
};

// Published before this rule; contracts are add-only (AGENTS.md rule 2), so
// these keep their names. Never add to this list.
const GRANDFATHERED = new Set([
  'tropis.user.v1.UserService/FindAll',
  'tropis.user.v1.UserService/FindById',
  'tropis.user.v1.UserService/FindSimilar',
]);

function protos(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      // Vendored upstream contracts keep their own names (buf.yaml ignore).
      return ['grpc', 'google', 'protoc-gen-openapiv2'].includes(name)
        ? []
        : protos(p);
    }
    return p.endsWith('.proto') ? [p] : [];
  });
}

const problems = [];
let rpcs = 0;
for (const file of protos(protoDir)) {
  // Comments out, so an example in a comment is not taken for an RPC.
  const text = readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  const pkg = /^package\s+([\w.]+);/m.exec(text)?.[1] ?? '';
  for (const service of text.matchAll(/service\s+(\w+)\s*\{([\s\S]*?)\n\}/g)) {
    for (const [, name] of service[2].matchAll(/rpc\s+(\w+)\s*\(/g)) {
      rpcs++;
      const full = `${pkg}.${service[1]}/${name}`;
      if (GRANDFATHERED.has(full)) continue;
      const verb = Object.keys(SYNONYMS).find((v) =>
        new RegExp(`^${v}(?=[A-Z]|$)`).test(name),
      );
      if (verb) {
        problems.push(
          `${relative(root, file)}: ${full} starts with "${verb}"; use ${SYNONYMS[verb]} (docs/api-conventions.md#naming)`,
        );
      }
    }
  }
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${rpcs} RPCs, none named with a synonym of a standard verb`);
