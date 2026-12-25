import 'reflect-metadata';
import { globSync, readFileSync } from 'fs';
import { join } from 'path';
import { shippedPolicy } from '../../../infrastructure/policy/__tests__/policy-doubles';
import {
  AUTHORIZE_KEY,
  type Permission,
} from '../../../transport/http/authz/authorize.decorator';

const SRC = join(__dirname, '../../..');

/** The permission of every handler and controller class of the backend. */
function declared(): Map<string, string> {
  const found = new Map<string, string>();
  const files = globSync('**/*.ts', { cwd: SRC }).filter(
    (file) =>
      !file.includes('__tests__') &&
      /^\s*@Authorize\(/m.test(readFileSync(join(SRC, file), 'utf8')),
  );
  for (const file of files) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const exported = Object.values(require(join(SRC, file)) as object);
    for (const type of exported) {
      if (typeof type !== 'function') continue;
      const proto = (type as { prototype?: object }).prototype ?? {};
      const targets = Object.values(Object.getOwnPropertyDescriptors(proto))
        .map((d) => d.value as unknown)
        .filter((value) => typeof value === 'function');
      for (const target of [type, ...targets] as object[]) {
        const permission = Reflect.getMetadata(AUTHORIZE_KEY, target) as
          | Permission
          | undefined;
        if (!permission) continue;
        found.set(`${permission.resource}:${permission.action}`, file);
      }
    }
  }
  return found;
}

describe('@Authorize and the policy', () => {
  // A misspelt one is refused to everybody, which nothing else reports: the
  // answer is an ordinary "forbidden".
  it('names only permissions some role holds', async () => {
    // Arrange
    const policy = await shippedPolicy();
    const held = await policy.permissions({
      id: 'u1',
      tenant: 'acme',
      roles: ['operator', 'admin', 'editor', 'viewer', 'member'],
    });

    // Act
    const asked = declared();

    // Assert
    expect(asked.size).toBeGreaterThan(20);
    expect([...asked].filter(([name]) => !held.includes(name))).toEqual([]);
  });
});
