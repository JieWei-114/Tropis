import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { captureLogs } from '../../../kernel/observability/__tests__/harness';
import { DEV_SECRETS } from '../../../config/dev-secrets.constants';
import { nearMisses, validatedConfigModule } from '../validated-config';

const VAULT_KEY = 'v'.repeat(43);

describe('validatedConfigModule', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  // Reproduces the gap: config was validated before the Vault adapter merged
  // its KV secrets, so a schema-declared key held only in Vault failed
  // validation (or lost to its default) and never reached ConfigService.
  it('validates after the Vault secrets are merged, so Vault can supply a declared key', async () => {
    delete process.env.JWT_PRIVATE_KEY;
    process.env.AUTH_HMAC_KEY = 'h'.repeat(32);
    delete process.env.API_KEY_SEAL_KEY;
    process.env.USER_DATA_KEY = 'k'.repeat(43);
    const preload = jest.fn(() => {
      process.env.JWT_PRIVATE_KEY = VAULT_KEY;
      process.env.API_KEY_SEAL_KEY = VAULT_KEY;
      return Promise.resolve(2);
    });

    const moduleRef = await Test.createTestingModule({
      imports: [await validatedConfigModule(preload)],
    }).compile();
    const config = moduleRef.get(ConfigService);

    expect(preload).toHaveBeenCalledTimes(1);
    expect(config.get('JWT_PRIVATE_KEY')).toBe(VAULT_KEY);
    expect(config.get('API_KEY_SEAL_KEY')).toBe(VAULT_KEY);
  });

  // A deployment still on the old MINIO_* names boots on them for one
  // release, and the log says which to rename.
  it('reads a renamed key under its old name and warns', async () => {
    // Required by the schema; set here so the test does not need a local .env.
    process.env.JWT_PRIVATE_KEY = 'k'.repeat(43);
    process.env.AUTH_HMAC_KEY = 'h'.repeat(32);
    process.env.API_KEY_SEAL_KEY = 'k'.repeat(43);
    process.env.USER_DATA_KEY = 'k'.repeat(43);
    delete process.env.S3_ENDPOINT;
    process.env.MINIO_ENDPOINT = 's3.example.com';
    const { records } = captureLogs();

    const moduleRef = await Test.createTestingModule({
      imports: [await validatedConfigModule(() => Promise.resolve(0))],
    }).compile();

    expect(moduleRef.get(ConfigService).get('S3_ENDPOINT')).toBe(
      's3.example.com',
    );
    expect(records).toContainEqual(
      expect.objectContaining({
        event: 'config.renamed-keys',
        'config.renamed_keys': 'MINIO_ENDPOINT',
      }),
    );
  });

  // The boot path every role takes: a production process holding the
  // placeholder JWT key of the dev overlay must not start.
  it('refuses to boot in production on a JWT secret committed to the repository', async () => {
    process.env.NODE_ENV = 'production';
    [process.env.JWT_PRIVATE_KEY] = DEV_SECRETS.JWT_PRIVATE_KEY;
    process.env.AUTH_HMAC_KEY = 'h'.repeat(32);
    delete process.env.ALLOW_DEV_SECRETS;

    await expect(
      validatedConfigModule(() => Promise.resolve(0)),
    ).rejects.toThrow(/JWT_PRIVATE_KEY is a development placeholder/);
  });

  // The scheduler signs no tokens; a pod still handed that key would leak it
  // when compromised. Named, never printed. Locally one .env serves all.
  it.each([
    ['production', true],
    ['test', false],
  ])(
    'in %s, warns about credentials the role does not use: %s',
    async (env, warns) => {
      process.env.NODE_ENV = env;
      process.env.SERVICE_ROLE = 'scheduler';
      process.env.KEYSPACE_ENV = 'staging';
      process.env.LOG_HASH_KEY = 'l'.repeat(32);
      process.env.REDIS_HOST = 'redis.example.com';
      process.env.REDIS_STATE_HOST = 'state.example.com';
      process.env.REDIS_CACHE_HOST = 'cache.example.com';
      process.env.JWT_PRIVATE_KEY = VAULT_KEY;
      const { records } = captureLogs();

      await validatedConfigModule(() => Promise.resolve(0));

      // A local .env may add more keys, so not the exact list.
      const named = records
        .filter((r) => r.event === 'config.needless-secrets')
        .flatMap((r) => String(r['config.keys']).split(','));
      expect(named.includes('JWT_PRIVATE_KEY')).toBe(warns);
      expect(named).not.toContain('LOG_HASH_KEY');
      expect(JSON.stringify(records)).not.toContain(VAULT_KEY);
    },
  );
});

describe('nearMisses', () => {
  const declared = ['MONGODB_URI', 'REDIS_HOST', 'RATE_LIMIT_AUTH', 'PORT'];

  it('names an undeclared key that is a typo of a declared one', () => {
    expect(
      nearMisses(['MONGOD_URI', 'REDISHOST', 'RATE_LIMT_AUTH'], declared),
    ).toEqual([
      { key: 'MONGOD_URI', declared: 'MONGODB_URI' },
      { key: 'REDISHOST', declared: 'REDIS_HOST' },
      { key: 'RATE_LIMT_AUTH', declared: 'RATE_LIMIT_AUTH' },
    ]);
  });

  it('ignores declared keys, unrelated variables and short names', () => {
    expect(
      nearMisses(
        ['MONGODB_URI', 'PATH', 'HOSTNAME', 'PORTS', 'npm_x'],
        declared,
      ),
    ).toEqual([]);
  });
});
