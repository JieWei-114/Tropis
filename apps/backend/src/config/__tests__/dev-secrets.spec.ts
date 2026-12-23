import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEV_SECRETS } from '../dev-secrets.constants';

const REPO = join(__dirname, '..', '..', '..', '..', '..');

// Every file that commits a value for one of the guarded keys.
const FILES = [
  'apps/backend/.env.example',
  'infra/k8s/overlays/dev/secret.yaml',
  'infra/k8s/overlays/local-kind/secret.yaml',
  'infra/vault/init.sh',
  'infra/docker/docker-compose.yml',
];

function committedValues(key: string): string[] {
  const pattern = new RegExp(
    `(?<![A-Z_])${key}[=:][ \\t]*['"]?(?:\\$\\{${key}:-)?([^'"\\s}]+)`,
    'g',
  );
  return FILES.flatMap((file) =>
    [...readFileSync(join(REPO, file), 'utf8').matchAll(pattern)].map(
      (m) => m[1],
    ),
  );
}

describe('DEV_SECRETS', () => {
  it.each(Object.keys(DEV_SECRETS) as (keyof typeof DEV_SECRETS)[])(
    'lists every %s value committed to the repository',
    (key) => {
      const committed = committedValues(key);
      expect(committed.length).toBeGreaterThan(0);
      for (const value of committed) {
        expect(DEV_SECRETS[key]).toContain(value);
      }
    },
  );
});
