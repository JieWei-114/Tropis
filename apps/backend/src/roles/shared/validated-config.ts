import type { DynamicModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import {
  envKeysOf,
  envSchemaFor,
  LOCAL_ENVS,
  needlessSecrets,
} from '../../config/env.validation';
import { createLogger } from '../../kernel/observability/logger';
import { secretsLoaded } from '../../infrastructure/secrets/secrets-env';
import { applyRenamedKeys } from '../../config/renamed-keys';

const logger = createLogger('config');

/**
 * The global, validated ConfigModule. ConfigModule.forRoot validates the
 * environment as soon as it is called, so the Vault KV secrets are merged
 * into process.env first: that way Vault can supply any key the schema
 * declares, and only a key missing from both falls back to its default
 * (development and test only for connection settings: env.validation.ts).
 *
 * Each role validates only the keys it uses (envSchemaFor).
 *
 * Unknown keys are allowed, because the environment also carries the
 * platform's own variables; one that is a near miss of a declared key (a
 * typo such as `MONGO_URI` for `MONGODB_URI`) is logged, since its value is
 * otherwise silently ignored.
 */
export async function validatedConfigModule(
  preload: () => Promise<unknown> = secretsLoaded,
): Promise<DynamicModule> {
  await preload();
  // After the Vault merge, which may supply an old name too.
  const renamed = applyRenamedKeys(process.env);
  if (renamed.length > 0) {
    logger.warn(
      'renamed-keys',
      'Configuration uses keys that were renamed; set the new names (config/renamed-keys.ts), the old ones stop working in the next release',
      { 'config.renamed_keys': renamed.join(',') },
    );
  }
  // Set by the role's entry point (roles/<role>/role.ts).
  const role = process.env.SERVICE_ROLE;
  const module = await ConfigModule.forRoot({
    isGlobal: true,
    envFilePath: '.env',
    validationSchema: envSchemaFor(role),
    validationOptions: {
      allowUnknown: true,
      abortEarly: false,
    },
  });
  for (const { key, declared } of nearMisses(Object.keys(process.env))) {
    logger.warn(
      'unknown-key',
      'Configuration key is not declared and is ignored; it looks like a typo of a declared one',
      { 'config.key': key, 'config.declared_key': declared },
    );
  }
  // Not refused: during a rollout a pod may still get the Secret of the
  // previous layout. Locally one .env serves every role.
  const needless = needlessSecrets(role, process.env);
  if (needless.length > 0 && !isLocal(process.env.NODE_ENV)) {
    logger.warn(
      'needless-secrets',
      'This role was given credentials it does not use; leave them out of its Secret, so a compromised pod cannot read them',
      { 'service.role': role, 'config.keys': needless.join(',') },
    );
  }
  return module;
}

function isLocal(env: string | undefined): boolean {
  return (LOCAL_ENVS as readonly (string | undefined)[]).includes(env);
}

/**
 * Undeclared keys within edit distance 2 of a declared one (or equal to it
 * apart from underscores), with that key. Short keys are left out: two
 * edits turn almost any short name into another.
 */
export function nearMisses(
  keys: readonly string[],
  declared: readonly string[] = envKeysOf('all'),
): { key: string; declared: string }[] {
  const known = new Set(declared);
  const squash = (k: string) => k.replace(/_/g, '');
  const out: { key: string; declared: string }[] = [];
  for (const key of keys) {
    if (known.has(key) || key.length < 6 || !/^[A-Z][A-Z0-9_]*$/.test(key)) {
      continue;
    }
    const match = declared.find(
      (d) => squash(d) === squash(key) || editDistance(d, key) <= 2,
    );
    if (match) out.push({ key, declared: match });
  }
  return out;
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length];
}
