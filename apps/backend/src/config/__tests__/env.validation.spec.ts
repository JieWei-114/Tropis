import { DEV_SECRETS } from '../dev-secrets.constants';
import { envValidationSchema } from '../env.validation';

const base = { NODE_ENV: 'development', JWT_SECRET: 'x'.repeat(32) };

/** What a production deployment with the default adapters must set. */
const PRODUCTION_CONNECTIONS = {
  CORS_ORIGIN: 'https://app.example.com',
  KEYSPACE_ENV: 'prod',
  MONGODB_URI: 'mongodb://mongo:27017/tropis',
  REDIS_HOST: 'redis',
  OPA_URL: 'http://opa:8181',
  PULSAR_SERVICE_URL: 'pulsar://pulsar:6650',
  PULSAR_NAMESPACE: 'tropis/prod',
  CLICKHOUSE_HOST: 'http://clickhouse:8123',
  CLICKHOUSE_USER: 'app',
  POSTGRES_HOST: 'postgres',
  POSTGRES_USER: 'app',
  POSTGRES_PASSWORD: 'p',
  POSTGRES_DB: 'tropis',
  ELASTICSEARCH_NODE: 'http://es:9200',
  MINIO_ENDPOINT: 'minio',
  MINIO_ACCESS_KEY: 'a',
  MINIO_SECRET_KEY: 's',
  SMTP_HOST: 'smtp',
  SMTP_FROM: 'noreply@example.com',
  TEMPORAL_ADDRESS: 'temporal:7233',
  TEMPORAL_NAMESPACE: 'prod',
};

describe('env validation', () => {
  describe('AEROSPIKE_HOSTS', () => {
    it('defaults to the host:port list the connection reads', () => {
      const { value } = envValidationSchema.validate(base) as {
        value: Record<string, unknown>;
      };
      expect(value.AEROSPIKE_HOSTS).toBe('localhost:3000');
      expect(value).not.toHaveProperty('AEROSPIKE_HOST');
      expect(value).not.toHaveProperty('AEROSPIKE_PORT');
    });

    it.each(['aerospike:3000', 'a:3000,b:3001'])('accepts %s', (hosts) => {
      expect(
        envValidationSchema.validate({ ...base, AEROSPIKE_HOSTS: hosts }).error,
      ).toBeUndefined();
    });

    it.each(['localhost', 'a:3000,', 'a:x'])('rejects %s', (hosts) => {
      expect(
        envValidationSchema.validate({ ...base, AEROSPIKE_HOSTS: hosts }).error,
      ).toBeDefined();
    });
  });

  describe('SERVICE_TOKEN with SIGNING_ADAPTER=native', () => {
    const check = (env: Record<string, string>) =>
      envValidationSchema.validate({ ...base, ...env }).error?.message;

    it('is optional for the in-process adapter', () => {
      expect(check({})).toBeUndefined();
      expect(check({ SIGNING_ADAPTER: 'inprocess' })).toBeUndefined();
    });

    it('is required, at least 32 characters, for the native service', () => {
      expect(check({ SIGNING_ADAPTER: 'native' })).toMatch(
        /SERVICE_TOKEN is required/,
      );
      expect(
        check({ SIGNING_ADAPTER: 'native', SERVICE_TOKEN: 'short' }),
      ).toMatch(/at least 32/);
      expect(
        check({ SIGNING_ADAPTER: 'native', SERVICE_TOKEN: 't'.repeat(32) }),
      ).toBeUndefined();
    });
  });

  describe('API_KEYS', () => {
    const check = (value: string) =>
      envValidationSchema.validate({ ...base, API_KEYS: value }).error;

    it('accepts tenant-bound keys', () => {
      expect(check('{"svc":{"secret":"s","tenantId":"acme"}}')).toBeUndefined();
      expect(check('{}')).toBeUndefined();
    });

    it.each([
      'not-json',
      '{"svc":"bare-secret"}',
      '{"svc":{"secret":"s"}}',
      '{"svc":{"secret":"s","tenantId":"bad tenant"}}',
    ])('rejects %s', (value) => {
      expect(check(value)).toBeDefined();
    });
  });
  describe('committed development secrets', () => {
    const validate = (env: Record<string, string>) =>
      envValidationSchema.validate(env, { abortEarly: false }).error;

    it.each(DEV_SECRETS.JWT_SECRET)(
      'refuses JWT_SECRET %s in production',
      (secret) => {
        const error = validate({
          ...PRODUCTION_CONNECTIONS,
          NODE_ENV: 'production',
          JWT_SECRET: secret,
        });
        expect(error?.message).toContain('JWT_SECRET');
        expect(error?.message).toContain('committed to the repository');
      },
    );

    it.each(DEV_SECRETS.OPA_TOKEN)(
      'refuses OPA_TOKEN %s in production',
      (token) => {
        const error = validate({
          ...base,
          ...PRODUCTION_CONNECTIONS,
          NODE_ENV: 'production',
          OPA_TOKEN: token,
        });
        expect(error?.message).toContain('OPA_TOKEN');
      },
    );

    it('refuses a committed SERVICE_TOKEN in production', () => {
      const error = validate({
        ...base,
        ...PRODUCTION_CONNECTIONS,
        NODE_ENV: 'production',
        SIGNING_ADAPTER: 'native',
        SERVICE_TOKEN: DEV_SECRETS.SERVICE_TOKEN[0],
      });
      expect(error?.message).toContain('SERVICE_TOKEN');
    });

    it('refuses an API key with a committed secret in production', () => {
      const error = validate({
        ...base,
        ...PRODUCTION_CONNECTIONS,
        NODE_ENV: 'production',
        API_KEYS: JSON.stringify({
          svc: { secret: DEV_SECRETS.API_KEYS[0], tenantId: 'acme' },
        }),
      });
      expect(error?.message).toContain('API_KEYS');
      expect(
        validate({
          ...base,
          ...PRODUCTION_CONNECTIONS,
          NODE_ENV: 'production',
          API_KEYS: '{"svc":{"secret":"a-real-secret","tenantId":"acme"}}',
        }),
      ).toBeUndefined();
    });

    it('accepts them outside production', () => {
      for (const NODE_ENV of ['development', 'test']) {
        expect(
          validate({
            NODE_ENV,
            JWT_SECRET: DEV_SECRETS.JWT_SECRET[0],
            OPA_TOKEN: DEV_SECRETS.OPA_TOKEN[0],
          }),
        ).toBeUndefined();
      }
    });

    it('accepts them in production on a cluster that opts in as a dev cluster', () => {
      expect(
        validate({
          ...PRODUCTION_CONNECTIONS,
          NODE_ENV: 'production',
          ALLOW_DEV_SECRETS: 'true',
          JWT_SECRET: DEV_SECRETS.JWT_SECRET[0],
          OPA_TOKEN: DEV_SECRETS.OPA_TOKEN[0],
        }),
      ).toBeUndefined();
    });

    it('accepts a real secret in production', () => {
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
      const env = { JWT_SECRET: 'x'.repeat(32) };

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

    it.each(Object.keys(PRODUCTION_CONNECTIONS))(
      'requires %s in production, naming the key and its shape',
      (key) => {
        // Arrange
        const env: Record<string, string> = {
          ...base,
          ...PRODUCTION_CONNECTIONS,
          NODE_ENV: 'production',
        };
        delete env[key];

        // Act
        const { error } = validate(env);

        // Assert
        expect(error?.message).toContain(
          `"${key}" is required outside development and test:`,
        );
      },
    );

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
});
