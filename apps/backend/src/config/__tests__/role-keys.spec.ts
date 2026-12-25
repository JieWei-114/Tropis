import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import * as ts from 'typescript';
import { envKeysOf, ROLES, type Role } from '../env.validation';

const SRC = join(__dirname, '..', '..');
const DECLARED = new Set(envKeysOf('all'));

/**
 * Keys in code a role loads but never runs, or reads only to find them unset;
 * anything else a role reaches must be in its table.
 */
const REACHED_NOT_USED: Partial<Record<Role, string[]>> = {
  // rpc.surface.ts and rpc-server.service.ts serve every tier.
  public: [
    'RPC_ADMIN_PORT',
    'RPC_INTERNAL_PORT',
    'SERVICE_TOKEN',
    'SERVICE_CALLER_TOKENS',
    // keys-adapter.ts names the token of either role.
    'KEYS_ADMIN_TOKEN',
  ],
  // Both verify tokens with JWT_PUBLIC_KEYS, which they require.
  admin: [
    'RPC_PUBLIC_PORT',
    'RPC_INTERNAL_PORT',
    'SERVICE_TOKEN',
    'SERVICE_CALLER_TOKENS',
    'JWT_PRIVATE_KEY',
    'KEYS_SERVICE_TOKEN',
    // It loads the warehouse only where that is switched off.
    'TRINO_URL',
  ],
  internal: [
    'RPC_PUBLIC_PORT',
    'RPC_ADMIN_PORT',
    'CORS_ORIGIN',
    'JWT_PRIVATE_KEY',
    'KEYS_SERVICE_TOKEN',
    'KEYS_ADMIN_TOKEN',
    'API_KEY_SEAL_KEY',
    'API_KEY_SEAL_KEY_PREVIOUS',
  ],
  // keys-adapter.ts and data-keys.module.ts name the keys of every holder.
  worker: [
    'SERVICE_TOKEN',
    'KEYS_SERVICE_TOKEN',
    'KEYS_ADMIN_TOKEN',
    'API_KEY_SEAL_KEY',
    'API_KEY_SEAL_KEY_PREVIOUS',
  ],
  // It only verifies tokens; http-exception and rpc code it shares with the
  // public role names the rest.
  realtime: [
    // Loaded with the user unit, made at the first use (userDataKeys).
    'USER_DATA_KEY',
    'USER_DATA_KEY_PREVIOUS',
    'KEYS_DATA_TOKEN',
    'API_KEY_SEAL_KEY',
    'API_KEY_SEAL_KEY_PREVIOUS',
    'JWT_PRIVATE_KEY',
    'KEYS_SERVICE_URL',
    'KEYS_SERVICE_TOKEN',
    'KEYS_ADMIN_TOKEN',
    'SERVICE_TOKEN',
  ],
};

/**
 * Keys whose names the code builds, that a library reads from the environment,
 * or that the schema itself reads.
 */
const NOT_NAMED_IN_CODE = /^(REDIS_|OTEL_|ALLOW_DEV_SECRETS$)/;

/** The declared keys named in any module the role's entry point imports. */
function reachedKeys(role: Role): Set<string> {
  const keys = new Set<string>();
  const seen = new Set<string>();
  const queue = [join(SRC, 'roles', role, 'main.ts')];
  const follow = (from: string, spec: ts.Expression | undefined) => {
    if (!spec || !ts.isStringLiteral(spec) || !spec.text.startsWith('.'))
      return;
    const base = resolve(dirname(from), spec.text);
    const file = [`${base}.ts`, join(base, 'index.ts')].find(
      (f) => existsSync(f) && statSync(f).isFile(),
    );
    if (file) queue.push(file);
  };
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const current = file;
    const inConfig = relative(SRC, current).startsWith('config');
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) {
        if (!node.importClause?.isTypeOnly)
          follow(current, node.moduleSpecifier);
      } else if (ts.isExportDeclaration(node)) {
        if (!node.isTypeOnly) follow(current, node.moduleSpecifier);
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        follow(current, node.arguments[0]);
      } else if (
        !inConfig &&
        (ts.isStringLiteralLike(node) || ts.isIdentifier(node)) &&
        DECLARED.has(node.text)
      ) {
        keys.add(node.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(
      ts.createSourceFile(
        current,
        readFileSync(current, 'utf8'),
        ts.ScriptTarget.Latest,
      ),
    );
  }
  return keys;
}

describe.each(ROLES)('configuration of the %s role', (role) => {
  const reached = reachedKeys(role);
  const configured = new Set(envKeysOf(role));

  // An unlisted key would be read unvalidated and without its default.
  it('covers every key its code reads', () => {
    const unused = REACHED_NOT_USED[role] ?? [];
    expect(
      [...reached].filter((k) => !configured.has(k) && !unused.includes(k)),
    ).toEqual([]);
  });

  // A key too many is one more secret the role must be handed to boot.
  it('asks for nothing its code does not read', () => {
    expect(
      [...configured].filter(
        (k) => !reached.has(k) && !NOT_NAMED_IN_CODE.test(k),
      ),
    ).toEqual([]);
  });
});
