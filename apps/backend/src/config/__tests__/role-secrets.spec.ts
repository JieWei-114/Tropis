import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  envKeysOf,
  envSchemaFor,
  needlessSecrets,
  ROLES,
} from '../env.validation';

const K8S = join(__dirname, '..', '..', '..', '..', '..', 'infra', 'k8s');
const read = (path: string) => readFileSync(join(K8S, path), 'utf8');

/** The documents of `kind` in a multi-document manifest, by name. */
function documents(path: string, kind: string): Map<string, string> {
  return new Map(
    read(path)
      .split(/^---$/m)
      .filter((doc) => new RegExp(`^kind: ${kind}$`, 'm').test(doc))
      .map((doc) => [/^ {2}name: (\S+)$/m.exec(doc)![1], doc]),
  );
}

const pairs = (text: string, pattern: RegExp): Record<string, string> =>
  Object.fromEntries([...text.matchAll(pattern)].map((m) => [m[1], m[2]]));

const placeholders = documents('overlays/dev/secret.yaml', 'Secret');
const synced = documents(
  'components/external-secrets/external-secret.yaml',
  'ExternalSecret',
);
const configOf = (path: string) =>
  pairs(read(path), /^([A-Z][A-Z0-9_]*)=(.*)$/gm);
const keysOf = (doc = '') => pairs(doc, /^ {2}([A-Z][A-Z0-9_]*): '(.*)'$/gm);
const placeholderKeys = (name: string) => keysOf(placeholders.get(name));

const base = configOf('base/backend/config.env');
/** What each cluster runs with; `local-kind` turns capabilities on. */
const clusters = [
  { cluster: 'dev', config: base, patches: new Map<string, string>() },
  {
    cluster: 'local-kind',
    config: { ...base, ...configOf('overlays/local-kind/config.env') },
    patches: documents('overlays/local-kind/secret.yaml', 'Secret'),
  },
];

describe.each(ROLES)('Secrets of backend-%s', (role) => {
  const names = [
    ...read(`base/backend/deployment-${role}.yaml`).matchAll(
      /secretRef:\s+name: (\S+)/g,
    ),
  ].map((m) => m[1]);

  it.each(clusters)(
    'carry what the role needs to boot in $cluster and nothing it does not use',
    ({ config, patches }) => {
      const secrets = Object.assign(
        {},
        ...names.map((name) => ({
          ...placeholderKeys(name),
          ...keysOf(patches.get(name)),
        })),
      ) as Record<string, string>;
      const env = {
        ...config,
        ...secrets,
        ALLOW_DEV_SECRETS: 'true',
        SERVICE_ROLE: role,
      };
      const { error } = envSchemaFor(role).validate(env, {
        allowUnknown: true,
        abortEarly: false,
      });
      expect(error).toBeUndefined();
      expect(needlessSecrets(role, env)).toEqual([]);
      const own = envKeysOf(role);
      expect(Object.keys(secrets).filter((k) => !own.includes(k))).toEqual([]);
    },
  );
});

it('Vault syncs the same Secrets and keys as the dev placeholders', () => {
  const keys = [...synced].map(([name, doc]) => [
    name,
    [...doc.matchAll(/secretKey: (\S+)/g)].map((m) => m[1]),
  ]);
  expect(Object.fromEntries(keys)).toEqual(
    Object.fromEntries(
      [...placeholders.keys()].map((n) => [n, Object.keys(placeholderKeys(n))]),
    ),
  );
});
