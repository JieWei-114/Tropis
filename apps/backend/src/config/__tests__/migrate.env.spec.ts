import { migrateEnvSchema } from '../env/migrate.env';

const production = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb://migrate:p@mongo:27017/tropis',
  OLAP_ADAPTER: 'disabled',
  VECTOR_ADAPTER: 'disabled',
};
const check = (env: Record<string, string>) =>
  migrateEnvSchema.validate({ ...production, ...env }).error?.message;

describe('what the migrate job reads', () => {
  it('needs the stores that are on, and none of the roles secrets', () => {
    expect(check({})).toBeUndefined();
    expect(check({ OLAP_ADAPTER: 'clickhouse' })).toMatch('CLICKHOUSE_HOST');
  });

  // The Secret always has both users (backend-migrate-secret): a store that is
  // off has an empty one.
  it('accepts an empty user only for a store that is off', () => {
    const empty = { CLICKHOUSE_USER: '', POSTGRES_USER: '' };
    expect(check(empty)).toBeUndefined();
    expect(
      check({
        ...empty,
        OLAP_ADAPTER: 'clickhouse',
        CLICKHOUSE_HOST: 'http://c',
      }),
    ).toMatch('CLICKHOUSE_USER');
  });

  it('refuses a production Mongo without a login', () => {
    expect(check({ MONGODB_URI: 'mongodb://mongo/tropis' })).toMatch(
      'no credentials',
    );
  });
});
