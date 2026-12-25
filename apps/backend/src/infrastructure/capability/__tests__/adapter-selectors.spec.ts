import { capabilityDown } from '../capability-status';
import { envValidationSchema } from '../../../config/env.validation';
import { MAIL_ADAPTERS } from '../../mail/mail.port';
import { OBJECTS_ADAPTERS } from '../../objects/objects.port';
import { OLAP_ADAPTERS } from '../../olap/olap.port';
import { SEARCH_ADAPTERS } from '../../search/search.port';
import { SECRETS_ADAPTERS } from '../../secrets/secrets.port';
import { KEYS_ADAPTERS } from '../../crypto/keys-adapter';
import { VECTOR_ADAPTERS } from '../../vector/vector.port';
import { WAREHOUSE_ADAPTERS } from '../../warehouse/warehouse.port';
import { WORKFLOW_ADAPTERS } from '../../workflow/workflow.port';

// The KEYS_ tokens and JWT_PUBLIC_KEYS: the native keys adapter needs them.
const base = {
  NODE_ENV: 'development',
  JWT_PRIVATE_KEY: 'x'.repeat(43),
  AUTH_HMAC_KEY: 'x'.repeat(32),
  API_KEY_SEAL_KEY: 'x'.repeat(43),
  USER_DATA_KEY: 'x'.repeat(43),
  JWT_PUBLIC_KEYS: 'x'.repeat(43),
  KEYS_SERVICE_TOKEN: 't'.repeat(32),
  KEYS_ADMIN_TOKEN: 'a'.repeat(32),
  KEYS_DATA_TOKEN: 'd'.repeat(32),
};

describe('adapter selectors in env validation', () => {
  it.each([
    ['VECTOR_ADAPTER', VECTOR_ADAPTERS, 'pgvector'],
    ['SEARCH_ADAPTER', SEARCH_ADAPTERS, 'elasticsearch'],
    ['OLAP_ADAPTER', OLAP_ADAPTERS, 'clickhouse'],
    ['WAREHOUSE_ADAPTER', WAREHOUSE_ADAPTERS, 'disabled'],
    ['OBJECTS_ADAPTER', OBJECTS_ADAPTERS, 's3'],
    ['WORKFLOW_ADAPTER', WORKFLOW_ADAPTERS, 'temporal'],
    // env: production's static secrets come from ESO (A-013).
    ['SECRETS_ADAPTER', SECRETS_ADAPTERS, 'env'],
    ['MAIL_ADAPTER', MAIL_ADAPTERS, 'smtp'],
    ['KEYS_ADAPTER', KEYS_ADAPTERS, 'local'],
  ] as const)(
    '%s accepts exactly its adapters, default %s',
    (name, adapters, fallback) => {
      const { value } = envValidationSchema.validate(base) as {
        value: Record<string, string>;
      };
      expect(value[name]).toBe(fallback);
      for (const adapter of adapters) {
        expect(
          envValidationSchema.validate({ ...base, [name]: adapter }).error,
        ).toBeUndefined();
      }
      expect(
        envValidationSchema.validate({ ...base, [name]: 'unknown' }).error,
      ).toBeDefined();
    },
  );
});

describe('capabilityDown', () => {
  it('names a connection failure whose message is empty', () => {
    const err = Object.assign(new AggregateError([], ''), {
      code: 'ECONNREFUSED',
    });
    expect(capabilityDown('clickhouse', err).message).toBe('ECONNREFUSED');
  });
});
