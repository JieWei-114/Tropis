import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { captureLogs } from '../../../kernel/observability/__tests__/harness';
import { nearMisses, validatedConfigModule } from '../validated-config';

describe('validatedConfigModule', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  // Reproduces the gap: config was validated before the Vault adapter merged
  // its KV secrets, so a schema-declared key held only in Vault failed
  // validation (or lost to its default) and never reached ConfigService.
  it('validates after the Vault secrets are merged, so Vault can supply a declared key', async () => {
    delete process.env.JWT_SECRET;
    delete process.env.API_KEYS;
    const preload = jest.fn(() => {
      process.env.JWT_SECRET = 'vault-supplied-secret-at-least-32-chars';
      process.env.API_KEYS = '{"k":{"secret":"s","tenantId":"t"}}';
      return Promise.resolve(2);
    });

    const moduleRef = await Test.createTestingModule({
      imports: [await validatedConfigModule(preload)],
    }).compile();
    const config = moduleRef.get(ConfigService);

    expect(preload).toHaveBeenCalledTimes(1);
    expect(config.get('JWT_SECRET')).toBe(
      'vault-supplied-secret-at-least-32-chars',
    );
    expect(config.get('API_KEYS')).toBe('{"k":{"secret":"s","tenantId":"t"}}');
  });

  // A deployment still on the old MINIO_* names boots on them for one
  // release, and the log says which to rename.
  it('reads a renamed key under its old name and warns', async () => {
    // Required by the schema; set here so the test does not need a local .env.
    process.env.JWT_SECRET = 'test-secret-at-least-32-characters-long';
    process.env.API_KEYS = '{}';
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
  // placeholder JWT secret of the dev overlay must not start.
  it('refuses to boot in production on a JWT secret committed to the repository', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'change_me_in_production_min_32_chars_long';
    delete process.env.ALLOW_DEV_SECRETS;

    await expect(
      validatedConfigModule(() => Promise.resolve(0)),
    ).rejects.toThrow(/JWT_SECRET is a development placeholder/);
  });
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
