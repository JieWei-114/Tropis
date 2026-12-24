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

  it('refuses a production Mongo without a login', () => {
    expect(check({ MONGODB_URI: 'mongodb://mongo/tropis' })).toMatch(
      'no credentials',
    );
  });
});
