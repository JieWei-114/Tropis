import { DEV_SECRETS } from '../dev-secrets.constants';
import {
  envKeysOf,
  envSchemaFor,
  envValidationSchema,
  needlessSecrets,
} from '../env.validation';

const base = {
  NODE_ENV: 'development',
  JWT_PRIVATE_KEY: 'x'.repeat(43),
  AUTH_HMAC_KEY: 'x'.repeat(32),
  API_KEY_SEAL_KEY: 'x'.repeat(43),
  USER_DATA_KEY: 'x'.repeat(43),
  LOG_HASH_KEY: 'k'.repeat(32),
};

/** What a production deployment with the default adapters must set. */
const PRODUCTION_CONNECTIONS = {
  CORS_ORIGIN: 'https://app.example.com',
  KEYSPACE_ENV: 'prod',
  MONGODB_URI: 'mongodb://app:p@mongo:27017/tropis',
  REDIS_HOST: 'redis',
  PULSAR_SERVICE_URL: 'pulsar://pulsar:6650',
  PULSAR_NAMESPACE: 'tropis/prod',
  PULSAR_TOKEN: 'token',
  CLICKHOUSE_HOST: 'http://clickhouse:8123',
  CLICKHOUSE_USER: 'app',
  POSTGRES_HOST: 'postgres',
  POSTGRES_USER: 'app',
  POSTGRES_PASSWORD: 'p',
  POSTGRES_DB: 'tropis',
  ELASTICSEARCH_NODE: 'http://es:9200',
  S3_ENDPOINT: 's3.internal',
  S3_ACCESS_KEY: 'a',
  S3_SECRET_KEY: 's',
  SMTP_HOST: 'smtp',
  SMTP_FROM: 'noreply@example.com',
  TEMPORAL_ADDRESS: 'temporal:7233',
  TEMPORAL_NAMESPACE: 'prod',
};

describe('env validation', () => {
  it.each([
    ['aerospike:3000', true],
    ['a:3000,b:3001', true],
    ['localhost', false],
    ['a:3000,', false],
    ['a:x', false],
  ])('AEROSPIKE_HOSTS=%s accepted: %s', (hosts, accepted) => {
    const { error } = envValidationSchema.validate({
      ...base,
      AEROSPIKE_HOSTS: hosts,
    });
    expect(error === undefined).toBe(accepted);
  });

  it('MIN_CLIENT_VERSIONS with a typo stops the boot, not every app', () => {
    const check = (MIN_CLIENT_VERSIONS: string) =>
      envValidationSchema.validate({ ...base, MIN_CLIENT_VERSIONS }).error;

    expect(check('ios@1.2.0,desktop@1.3.0')).toBeUndefined();
    expect(check('ios=1.2.0')?.message).toMatch(/^MIN_CLIENT_VERSIONS: /);
  });

  describe('KEYS_ADAPTER', () => {
    const check = (env: Record<string, string>) =>
      envSchemaFor(env.SERVICE_ROLE).validate({
        NODE_ENV: 'development',
        KEYS_ADAPTER: 'native',
        ...env,
      }).error?.message;
    const DATA = { KEYS_DATA_TOKEN: 'd'.repeat(32) };
    const PUBLIC = {
      ...DATA,
      SERVICE_ROLE: 'public',
      JWT_PUBLIC_KEYS: 'x'.repeat(43),
    };
    const ADMIN = { ...PUBLIC, SERVICE_ROLE: 'admin' };

    it('native: the sign-in role needs its token and the public keys, no private key', () => {
      expect(
        check({ ...PUBLIC, KEYS_SERVICE_TOKEN: 't'.repeat(32) }),
      ).toBeUndefined();
      expect(check({ ...PUBLIC })).toMatch(/"KEYS_SERVICE_TOKEN" is required/);
      expect(check({ ...PUBLIC, KEYS_SERVICE_TOKEN: 'short' })).toMatch(
        /at least 32/,
      );
      expect(
        check({
          ...DATA,
          SERVICE_ROLE: 'public',
          KEYS_SERVICE_TOKEN: 't'.repeat(32),
        }),
      ).toMatch(/"JWT_PUBLIC_KEYS" is required/);
    });

    it('native: the admin role needs its own token, not the one that signs people in', () => {
      expect(
        check({ ...ADMIN, KEYS_ADMIN_TOKEN: 'a'.repeat(32) }),
      ).toBeUndefined();
      expect(check({ ...ADMIN })).toMatch(/"KEYS_ADMIN_TOKEN" is required/);
      expect(envKeysOf('admin')).not.toContain('KEYS_SERVICE_TOKEN');
      expect(envKeysOf('public')).not.toContain('KEYS_ADMIN_TOKEN');
    });

    // Reproduces the gap: the service token and the data keys crossed the
    // cluster in the clear.
    it('native: production speaks TLS to the keys service', () => {
      const url = (env: Record<string, string>) =>
        envSchemaFor('worker').validate(
          { NODE_ENV: 'development', KEYS_ADAPTER: 'native', ...DATA, ...env },
          { abortEarly: false },
        ).error?.message ?? '';
      const http = { KEYS_SERVICE_URL: 'http://keys-svc:50052' };
      const refusal = /"KEYS_SERVICE_URL" must be https/;
      expect(url({ ...http, NODE_ENV: 'production' })).toMatch(refusal);
      expect(
        url({
          NODE_ENV: 'production',
          KEYS_SERVICE_URL: 'https://keys-svc:50052',
        }),
      ).not.toMatch(/KEYS_SERVICE_URL/);
      expect(url(http)).toBe('');
      expect(
        url({ ...http, NODE_ENV: 'production', KEYS_ADAPTER: 'local' }),
      ).not.toMatch(/KEYS_SERVICE_URL/);
    });

    it('native: asks the other roles that read users for the token of that alone', () => {
      expect(check({ ...PUBLIC, SERVICE_ROLE: 'internal' })).toBeUndefined();
      expect(check({ ...DATA, SERVICE_ROLE: 'worker' })).toBeUndefined();
      expect(check({ SERVICE_ROLE: 'worker' })).toMatch(
        /"KEYS_DATA_TOKEN" is required/,
      );
      expect(check({ SERVICE_ROLE: 'scheduler' })).toBeUndefined();
    });
  });

  it.each([
    ['7d', true],
    ['8d', false],
    ['15', false],
  ])('JWT_EXPIRES_IN=%s accepted: %s', (value, accepted) => {
    const { error } = envValidationSchema.validate({
      ...base,
      JWT_EXPIRES_IN: value,
    });
    expect(error === undefined).toBe(accepted);
  });

  describe('committed development secrets', () => {
    const validate = (env: Record<string, string>) =>
      envSchemaFor(env.SERVICE_ROLE).validate(env, { abortEarly: false }).error;

    it.each(['JWT_PRIVATE_KEY', 'SERVICE_TOKEN'] as const)(
      'refuses a committed %s in production',
      (key) => {
        const error = validate({
          ...base,
          ...PRODUCTION_CONNECTIONS,
          NODE_ENV: 'production',
          [key]: DEV_SECRETS[key][0],
        });
        expect(error?.message).toContain(key);
        expect(error?.message).toContain('committed to the repository');
      },
    );

    // Least privilege: only a role that signs people in needs, and must
    // have, the keys that issue sessions.
    it.each([
      ['public', {}, /JWT_PRIVATE_KEY.*AUTH_HMAC_KEY.*API_KEY_SEAL_KEY/s],
      ['all', {}, /JWT_PRIVATE_KEY.*AUTH_HMAC_KEY.*API_KEY_SEAL_KEY/s],
      ['internal', {}, /"JWT_PUBLIC_KEYS" is required/],
      [
        'internal',
        { JWT_PUBLIC_KEYS: 'x'.repeat(43), USER_DATA_KEY: 'x'.repeat(43) },
        null,
      ],
      [
        'admin',
        {},
        /"JWT_PUBLIC_KEYS" is required.*"API_KEY_SEAL_KEY" is req/s,
      ],
      ['worker', {}, /^"USER_DATA_KEY" is required[^"]*$/],
      ['scheduler', {}, null],
    ])('asks the %s role with %j for its own keys', (role, keys, missing) => {
      const error = validate({
        NODE_ENV: 'development',
        SERVICE_ROLE: role,
        ...keys,
      } as Record<string, string>);
      if (missing) expect(error?.message).toMatch(missing);
      else expect(error).toBeUndefined();
    });

    it('accepts them outside production, or on a cluster that opts in as a dev cluster', () => {
      const committed = {
        JWT_PRIVATE_KEY: DEV_SECRETS.JWT_PRIVATE_KEY[0],
        AUTH_HMAC_KEY: DEV_SECRETS.AUTH_HMAC_KEY[0],
        API_KEY_SEAL_KEY: DEV_SECRETS.API_KEY_SEAL_KEY[0],
        USER_DATA_KEY: DEV_SECRETS.USER_DATA_KEY[0],
      };
      for (const NODE_ENV of ['development', 'test']) {
        expect(validate({ NODE_ENV, ...committed })).toBeUndefined();
      }
      expect(
        validate({
          ...PRODUCTION_CONNECTIONS,
          NODE_ENV: 'production',
          ALLOW_DEV_SECRETS: 'true',
          ...committed,
        }),
      ).toBeUndefined();
    });

    it('accepts real secrets in production', () => {
      expect(
        validate({
          ...base,
          ...PRODUCTION_CONNECTIONS,
          NODE_ENV: 'production',
        }),
      ).toBeUndefined();
    });
  });

  describe('NODE_ENV and connection settings', () => {
    const validate = (env: Record<string, string>) =>
      envValidationSchema.validate(env, { abortEarly: false });

    it('requires NODE_ENV instead of assuming development', () => {
      // Arrange
      const env = {
        JWT_PRIVATE_KEY: 'x'.repeat(43),
        AUTH_HMAC_KEY: 'x'.repeat(32),
      };

      // Act
      const { error } = validate(env);

      // Assert
      expect(error?.message).toContain('NODE_ENV is required');
    });

    it('falls back to the local stack in development and test', () => {
      for (const NODE_ENV of ['development', 'test']) {
        const { error, value } = validate({ ...base, NODE_ENV }) as {
          error?: Error;
          value: Record<string, unknown>;
        };
        expect(error).toBeUndefined();
        expect(value.MONGODB_URI).toBe('mongodb://localhost:27017/tropis');
        expect(value.KEYSPACE_ENV).toBe(NODE_ENV);
      }
    });

    it('requires every connection setting in production, naming the key and its shape', () => {
      // Arrange
      const env = { ...base, NODE_ENV: 'production' };

      // Act
      const { error } = validate(env);

      // Assert
      for (const key of Object.keys(PRODUCTION_CONNECTIONS)) {
        expect(error?.message).toMatch(
          new RegExp(
            `"?${key}"? is required (outside development and test|in production):`,
          ),
        );
      }
    });

    it('does not require the settings of an adapter that is off', () => {
      // Arrange
      const env: Record<string, string> = {
        ...base,
        ...PRODUCTION_CONNECTIONS,
        NODE_ENV: 'production',
        VECTOR_ADAPTER: 'disabled',
      };
      for (const key of ['POSTGRES_HOST', 'POSTGRES_USER', 'POSTGRES_DB']) {
        delete env[key];
      }

      // Act / Assert
      expect(validate(env).error).toBeUndefined();
    });

    it('requires an OAuth callback URL only once the provider is configured', () => {
      const prod = {
        ...base,
        ...PRODUCTION_CONNECTIONS,
        NODE_ENV: 'production',
      };
      expect(validate(prod).error).toBeUndefined();
      expect(
        validate({ ...prod, GOOGLE_CLIENT_ID: 'id' }).error?.message,
      ).toContain('"GOOGLE_CALLBACK_URL" is required');
    });
  });

  describe('SERVICE_CALLER_TOKENS', () => {
    const TOKEN = 'b'.repeat(32);
    const methods = [
      'tropis.user.internal.v1.UserInternalService/GetUserByEmail',
    ];
    const validate = (callers: unknown, NODE_ENV = 'production') =>
      envValidationSchema.validate({
        ...base,
        ...PRODUCTION_CONNECTIONS,
        NODE_ENV,
        SERVICE_CALLER_TOKENS: JSON.stringify(callers),
      }).error;

    it.each([
      { billing: { token: TOKEN, tenants: ['acme', 'globex'], methods } },
      { reports: { token: TOKEN, tenants: '*', methods } },
      { reports: { token: TOKEN, tenants: '*', methods: ['a.b.v1.C/*'] } },
    ])('accepts callers with their tenants: %j', (callers) => {
      expect(validate(callers)).toBeUndefined();
    });

    // Reproduces the gap: a caller given only a token may act for any tenant.
    it('refuses a caller without tenants, in production only', () => {
      expect(validate({ billing: TOKEN })?.message).toContain(
        'gives a caller only a token',
      );
      expect(validate({ billing: TOKEN }, 'development')).toBeUndefined();
    });

    it.each([
      { billing: { token: TOKEN, tenants: [], methods } },
      { billing: { token: TOKEN, tenants: ['acme', 'acme'], methods } },
      { billing: { token: TOKEN, tenants: ['not a tenant'], methods } },
      { billing: { token: TOKEN, tenants: 'acme', methods } },
      { billing: { token: 'short', tenants: ['acme'], methods } },
      { billing: { token: TOKEN, methods } },
      { billing: { token: TOKEN, tenants: ['acme'] } },
      { billing: { token: TOKEN, tenants: ['acme'], methods: ['*'] } },
      { billing: { token: TOKEN, tenants: ['acme'], methods: ['GetUser'] } },
    ])('refuses a malformed entry: %j', (callers) => {
      expect(validate(callers)?.message).toContain(
        'SERVICE_CALLER_TOKENS must be a JSON object',
      );
    });

    it('refuses two callers with the same token', () => {
      expect(
        validate({
          billing: { token: TOKEN, tenants: ['acme'], methods },
          reports: { token: TOKEN, tenants: ['acme'], methods },
        })?.message,
      ).toContain('the same token');
    });
  });

  it('reads OBJECTS_ADAPTER=minio, the former name, as s3', () => {
    const { value } = envValidationSchema.validate({
      ...base,
      OBJECTS_ADAPTER: 'minio',
    }) as { value: Record<string, unknown> };
    expect(value.OBJECTS_ADAPTER).toBe('s3');
  });

  describe('LOG_HASH_KEY', () => {
    const prod = { ...base, ...PRODUCTION_CONNECTIONS, NODE_ENV: 'production' };

    it('is required in production, and optional in development', () => {
      const env = { ...prod, LOG_HASH_KEY: undefined };
      expect(envValidationSchema.validate(env).error?.message).toContain(
        'LOG_HASH_KEY is required in production',
      );
      expect(
        envValidationSchema.validate({ ...base, LOG_HASH_KEY: undefined })
          .error,
      ).toBeUndefined();
    });

    it('refuses a committed one in production', () => {
      expect(
        envValidationSchema.validate({
          ...prod,
          LOG_HASH_KEY: DEV_SECRETS.LOG_HASH_KEY[0],
        }).error?.message,
      ).toContain('committed to the repository');
    });
  });

  describe('MONGODB_URI in production', () => {
    const prod = {
      ...base,
      ...PRODUCTION_CONNECTIONS,
      NODE_ENV: 'production',
    };
    const validate = (MONGODB_URI: string, extra = {}) =>
      envValidationSchema.validate({ ...prod, ...extra, MONGODB_URI }).error;

    // Reproduces the gap: the k8s base pointed every role at a Mongo with no
    // credentials, and production booted against it.
    it('refuses a URI without credentials', () => {
      expect(validate('mongodb://mongodb-svc:27017/tropis')?.message).toContain(
        'MONGODB_URI has no credentials',
      );
    });

    it.each([
      'mongodb://app:p%40ss@m1:27017,m2:27017,m3:27017/tropis?replicaSet=rs0',
      'mongodb+srv://app:p@cluster0.example.net/tropis',
      'mongodb://m1:27017/tropis?authMechanism=MONGODB-X509&tls=true',
      'mongodb+srv://cluster0.example.net/tropis?authMechanism=MONGODB-AWS',
    ])('accepts an authenticating URI: %s', (uri) => {
      expect(validate(uri)).toBeUndefined();
    });

    // Reproduces the gap: Joi's uri() rejected a replica set's comma-separated
    // hosts, so the 3-node set production runs could not boot at all.
    it('accepts a replica set outside production too', () => {
      const { error } = envValidationSchema.validate({
        ...base,
        MONGODB_URI: 'mongodb://m1:27017,m2:27017/tropis?replicaSet=rs0',
      });
      expect(error).toBeUndefined();
    });

    it('still refuses what is not a mongodb URI', () => {
      expect(validate('postgres://app:p@db/tropis')?.message).toContain(
        'mongodb URI',
      );
    });

    it('accepts one without credentials on a dev cluster that opts in', () => {
      expect(
        validate('mongodb://mongodb-svc:27017/tropis', {
          ALLOW_DEV_SECRETS: 'true',
        }),
      ).toBeUndefined();
    });
  });

  describe('OTEL_EXPORTER_OTLP_ENDPOINT', () => {
    const check = (value: string) =>
      envValidationSchema.validate({
        ...base,
        OTEL_EXPORTER_OTLP_ENDPOINT: value,
      }).error;

    it('accepts a base URL', () => {
      expect(check('http://otel-collector-svc:4318')).toBeUndefined();
    });

    it.each([
      'http://otel-collector-svc:4318/v1/traces',
      'http://otel-collector-svc:4318/v1/traces/',
    ])('rejects the full traces URL %s', (value) => {
      expect(check(value)?.message).toContain(
        'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
      );
    });
  });

  describe('envSchemaFor', () => {
    // Reproduces the gap: every role was refused without every other role's
    // connections, so each had to be handed all of them.
    it('boots the scheduler in production on Redis and its own keys alone', () => {
      const { error, value } = envSchemaFor('scheduler').validate({
        NODE_ENV: 'production',
        SERVICE_ROLE: 'scheduler',
        KEYSPACE_ENV: 'prod',
        REDIS_HOST: 'redis',
        LOG_HASH_KEY: 'k'.repeat(32),
      }) as { error?: Error; value: Record<string, unknown> };
      expect(error).toBeUndefined();
      expect(value).not.toHaveProperty('SMTP_PORT');
    });

    it('refuses a role that does not exist', () => {
      const env = { ...base, SERVICE_ROLE: 'shceduler' };
      expect(
        envSchemaFor(env.SERVICE_ROLE).validate(env).error?.message,
      ).toContain('SERVICE_ROLE');
    });
  });

  it('names the credentials a role was given and does not use', () => {
    const env = { MONGODB_URI: 'm', SMTP_PASS: 'p', JWT_PRIVATE_KEY: '' };
    expect(needlessSecrets('scheduler', env)).toEqual([
      'MONGODB_URI',
      'SMTP_PASS',
    ]);
    expect(needlessSecrets('worker', env)).toEqual([]);
    expect(needlessSecrets('all', env)).toEqual([]);
  });
});
