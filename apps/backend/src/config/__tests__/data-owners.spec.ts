import { readdirSync, readFileSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';
import { Mongoose, Schema, type Model } from 'mongoose';
import * as ts from 'typescript';
import {
  DATA_OWNERS,
  ownerOf,
  type DataOwnership,
  type DataStore,
} from '../data-owners';

/**
 * Holds config/data-owners.ts to the code: every stored name the code uses
 * is listed under the unit whose folder uses it, and every listed name is
 * still used by its owner. Read from the syntax tree, so comments and docs
 * that mention a table or a collection do not count.
 */

const SRC = resolve(__dirname, '../..');

/** `foundation/user` for src/foundation/user/..., undefined outside a unit. */
function unitOf(file: string): string | undefined {
  const m =
    /^(foundation|features|infrastructure|transport|common)\/([^/]+)\//.exec(
      relative(SRC, file),
    );
  return m ? `${m[1]}/${m[2]}` : undefined;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      return e.name === '__tests__' || e.name === 'gen'
        ? []
        : sourceFiles(path);
    }
    return e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [path] : [];
  });
}

interface Parsed {
  file: string;
  unit: string | undefined;
  source: ts.SourceFile;
  /** Every string literal and template text in the file. */
  strings: string[];
}

// The registry names every table itself.
const REGISTRY = resolve(SRC, 'config/data-owners.ts');

const parsed: Parsed[] = sourceFiles(SRC)
  .filter((file) => file !== REGISTRY)
  .map((file) => {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const strings: string[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)
      ) {
        strings.push(node.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return { file, unit: unitOf(file), source, strings };
  });

interface Use {
  store: DataStore;
  name: string;
  unit: string | undefined;
  file: string;
}

function walk(source: ts.SourceFile, fn: (node: ts.Node) => void): void {
  const visit = (node: ts.Node): void => {
    fn(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** `defineKey({ module: 'x' })` → key module x. */
function keyUses(): Use[] {
  const uses: Use[] = [];
  for (const p of parsed) {
    walk(p.source, (node) => {
      if (
        !ts.isCallExpression(node) ||
        node.expression.getText(p.source) !== 'defineKey'
      ) {
        return;
      }
      const [spec] = node.arguments;
      if (!spec || !ts.isObjectLiteralExpression(spec)) return;
      for (const prop of spec.properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          prop.name.getText(p.source) === 'module' &&
          ts.isStringLiteral(prop.initializer)
        ) {
          uses.push({
            store: 'keys',
            name: prop.initializer.text,
            unit: p.unit,
            file: p.file,
          });
        }
      }
    });
  }
  return uses;
}

/**
 * `MongooseModule.forFeature([{ name: X.name, schema: XSchema }])` → the
 * collection Mongoose gives that model, with the unit of the module that
 * registers it.
 */
async function mongoUses(): Promise<Use[]> {
  const uses: Use[] = [];
  for (const p of parsed) {
    const entries: { name: string; schema: string }[] = [];
    walk(p.source, (node) => {
      if (
        !ts.isCallExpression(node) ||
        node.expression.getText(p.source) !== 'MongooseModule.forFeature'
      ) {
        return;
      }
      const [list] = node.arguments;
      if (!list || !ts.isArrayLiteralExpression(list)) return;
      for (const el of list.elements) {
        if (!ts.isObjectLiteralExpression(el)) continue;
        const field = (key: string) =>
          el.properties
            .filter(ts.isPropertyAssignment)
            .find((a) => a.name.getText(p.source) === key)
            ?.initializer.getText(p.source);
        const name = field('name');
        const schema = field('schema');
        if (name && schema) {
          entries.push({ name: name.replace(/\.name$/, ''), schema });
        }
      }
    });
    if (entries.length === 0) continue;
    const imports = importedFrom(p);
    for (const { name, schema } of entries) {
      const from = imports.get(schema);
      if (!from) throw new Error(`${p.file}: cannot find ${schema}'s import`);
      // require, not import(): the unit suite runs without
      // --experimental-vm-modules, which a dynamic import needs under Jest.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(from) as Record<string, unknown>;
      const value = mod[schema];
      if (!(value instanceof Schema)) {
        throw new Error(`${p.file}: ${schema} is not a Mongoose schema`);
      }
      const model: Model<unknown> = new Mongoose().model<unknown>(
        name,
        value as Schema<unknown>,
      );
      uses.push({
        store: 'mongo',
        name: model.collection.collectionName,
        unit: p.unit,
        file: p.file,
      });
    }
  }
  return uses;
}

/** Imported identifier → absolute module path, for relative imports. */
function importedFrom(p: Parsed): Map<string, string> {
  const map = new Map<string, string>();
  for (const stmt of p.source.statements) {
    if (
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier) ||
      !stmt.moduleSpecifier.text.startsWith('.')
    ) {
      continue;
    }
    const path = resolve(dirname(p.file), stmt.moduleSpecifier.text);
    const named = stmt.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) {
      for (const el of named.elements) map.set(el.name.text, path);
    }
  }
  return map;
}

/** ClickHouse tables: every `logs.<table>` in a string. */
function olapUses(): Use[] {
  return parsed.flatMap((p) =>
    p.strings.flatMap((s) =>
      [...s.matchAll(/\blogs\.([a-z0-9_]+)/g)].map((m) => ({
        store: 'olap' as const,
        name: `logs.${m[1]}`,
        unit: p.unit,
        file: p.file,
      })),
    ),
  );
}

/**
 * Postgres tables: the table after FROM, INTO, UPDATE, JOIN or TABLE in a
 * string that reads as SQL, and every string that names a listed table.
 * Not tables of a unit: ClickHouse `logs.x` (olapUses), Postgres's own
 * catalogs (`pg_*`, `information_schema`), which adapters read to check
 * their setup, and a CTE the file names with `name AS [MATERIALIZED] (`.
 */
function sqlUses(): Use[] {
  const listed = new Set(names('sql'));
  return parsed.flatMap((p) => {
    // Per file: a template's `${}` splits one statement into several parts.
    const ctes = new Set(
      p.strings.flatMap((s) =>
        [
          ...s.matchAll(
            /\b([a-z_][a-z0-9_]*)\s+AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?\(/g,
          ),
        ].map((m) => m[1]),
      ),
    );
    return p.strings.flatMap((s) => {
      const found = new Set<string>();
      for (const m of s.matchAll(
        /\b(?:FROM|INTO|UPDATE|JOIN|TABLE)\s+([a-z_][a-z0-9_]*)\b(?!\.)/g,
      )) {
        const table = m[1];
        if (/^(pg_|information_schema$)/.test(table) || ctes.has(table)) {
          continue;
        }
        found.add(table);
      }
      if (listed.has(s)) found.add(s);
      return [...found].map((name) => ({
        store: 'sql' as const,
        name,
        unit: p.unit,
        file: p.file,
      }));
    });
  });
}

/**
 * Search indexes and vector collections, by their declaration: a constant
 * named `*_SEARCH_INDEX` or `*_VECTOR_COLLECTION`. Their names are common
 * words (`users` is also the Mongo collection and a REST path), so a string
 * equal to one is no evidence of a use.
 */
const DECLARED = {
  search: /_SEARCH_INDEX$/,
  vector: /_VECTOR_COLLECTION$/,
} as const;

function declaredUses(store: keyof typeof DECLARED): Use[] {
  const uses: Use[] = [];
  for (const p of parsed) {
    walk(p.source, (node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        DECLARED[store].test(node.name.text) &&
        node.initializer &&
        ts.isStringLiteral(node.initializer)
      ) {
        uses.push({
          store,
          name: node.initializer.text,
          unit: p.unit,
          file: p.file,
        });
      }
    });
  }
  return uses;
}

/**
 * Graph labels and relationship types (`User`, `MEMBER_OF`): a string equal
 * to a listed one is a use of it.
 */
function namedUses(store: 'graph'): Use[] {
  const listed = new Set(names(store));
  return parsed.flatMap((p) =>
    p.strings
      .filter((s) => listed.has(s))
      .map((name) => ({ store, name, unit: p.unit, file: p.file })),
  );
}

function names(store: DataStore): string[] {
  return (Object.values(DATA_OWNERS) as DataOwnership[]).flatMap(
    (o) => o[store] ?? [],
  );
}

/** "file: store name (owner X)" for each use outside its owner. */
function strays(uses: Use[]): string[] {
  return uses
    .filter((u) => ownerOf(u.store, u.name) !== u.unit)
    .map(
      (u) =>
        `${relative(SRC, u.file)}: ${u.store} ${u.name} (owner: ${ownerOf(u.store, u.name) ?? 'none'})`,
    );
}

/** Listed names their owner no longer uses. */
function stale(store: DataStore, uses: Use[]): string[] {
  return Object.entries(DATA_OWNERS).flatMap(([unit, owned]) =>
    ((owned as DataOwnership)[store] ?? [])
      .filter((name) => !uses.some((u) => u.name === name && u.unit === unit))
      .map((name) => `${unit}: ${store} ${name}`),
  );
}

describe('data owners (config/data-owners.ts)', () => {
  it('lists every Mongo collection under the unit that registers its model', async () => {
    const uses = await mongoUses();
    expect(strays(uses)).toEqual([]);
    expect(stale('mongo', uses)).toEqual([]);
  });

  it('lists every keyspace module under the unit that defines its keys', () => {
    const uses = keyUses();
    expect(strays(uses)).toEqual([]);
    expect(stale('keys', uses)).toEqual([]);
  });

  it.each([
    ['olap', olapUses],
    ['sql', sqlUses],
    ['vector', () => declaredUses('vector')],
    ['search', () => declaredUses('search')],
    ['graph', () => namedUses('graph')],
  ] as const)(
    'lists every %s name under the one unit that uses it',
    (store, usesOf) => {
      const uses = usesOf();
      expect(strays(uses)).toEqual([]);
      expect(stale(store, uses)).toEqual([]);
    },
  );

  it('gives every name one owner per store', () => {
    const stores: DataStore[] = [
      'mongo',
      'keys',
      'olap',
      'sql',
      'vector',
      'search',
      'graph',
    ];
    for (const store of stores) {
      const all = names(store);
      expect(all.filter((n, i) => all.indexOf(n) !== i)).toEqual([]);
    }
  });
});
