import { toTenantId } from '../../../kernel/keyspace';
import {
  RelationalTenancyError,
  PostgresRelationalAdapter,
  tenantIsolationStatements,
} from '../adapters/postgres/postgres-relational.adapter';
import { postgresPoolConfig } from '../adapters/postgres/postgres-relational.module';
import {
  RELATIONAL_TENANT_ROLE,
  RELATIONAL_TENANT_SETTING,
} from '../relational.port';

describe('PostgresRelationalAdapter', () => {
  it('passes SQL and positional parameters through and returns the rows', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ a: 1 }] });
    const adapter = new PostgresRelationalAdapter({ query } as never);
    await expect(adapter.query('SELECT $1', [1])).resolves.toEqual([{ a: 1 }]);
    expect(query).toHaveBeenCalledWith('SELECT $1', [1]);
  });

  it('reports down when SELECT 1 fails', async () => {
    const adapter = new PostgresRelationalAdapter({
      query: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    } as never);
    await expect(adapter.health()).resolves.toEqual({
      status: 'down',
      adapter: 'postgres',
      message: 'ECONNREFUSED',
    });
  });
});

describe('PostgresRelationalAdapter.withTenant', () => {
  const makePool = (failOn?: string) => {
    const calls: string[] = [];
    const client = {
      release: jest.fn(),
      query: jest.fn((sql: string, params?: unknown[]) => {
        calls.push(params ? `${sql} ${JSON.stringify(params)}` : sql);
        return sql === failOn
          ? Promise.reject(new Error('connection lost'))
          : Promise.resolve({ rows: [] });
      }),
    };
    const connect = jest.fn().mockResolvedValue(client);
    return { calls, client, pool: { connect } as never, connect };
  };

  it('sets the tenant and switches role in one statement inside the transaction before running fn', async () => {
    const { calls, client, pool } = makePool();
    await new PostgresRelationalAdapter(pool).withTenant(
      toTenantId('acme'),
      (tx) => tx.query('SELECT * FROM t'),
    );
    expect(calls).toEqual([
      'BEGIN',
      `SELECT set_config($1, $2, true), set_config('role', $3, true) ${JSON.stringify([RELATIONAL_TENANT_SETTING, 'acme', RELATIONAL_TENANT_ROLE])}`,
      'SELECT * FROM t',
      'COMMIT',
    ]);
    expect(client.release).toHaveBeenCalledWith(undefined);
  });

  it('rolls back and returns the connection when fn throws', async () => {
    const { calls, client, pool } = makePool();
    await expect(
      new PostgresRelationalAdapter(pool).withTenant(toTenantId('acme'), () =>
        Promise.reject(new Error('boom')),
      ),
    ).rejects.toThrow('boom');
    expect(calls.at(-1)).toBe('ROLLBACK');
    expect(client.release).toHaveBeenCalledWith(undefined);
  });

  // Handed back, it could still be inside the tenant's transaction.
  it('closes a connection that could not roll back instead of reusing it', async () => {
    const { client, pool } = makePool('ROLLBACK');
    await expect(
      new PostgresRelationalAdapter(pool).withTenant(toTenantId('acme'), () =>
        Promise.reject(new Error('boom')),
      ),
    ).rejects.toThrow('boom');
    expect(client.release).toHaveBeenCalledWith(expect.any(Error));
  });

  it('refuses a malformed tenant before opening a connection', async () => {
    const { connect, pool } = makePool();
    await expect(
      new PostgresRelationalAdapter(pool).withTenant('a b' as never, () =>
        Promise.resolve(),
      ),
    ).rejects.toBeInstanceOf(RelationalTenancyError);
    expect(connect).not.toHaveBeenCalled();
  });

  it('rejects an unsafe table name for isolation DDL', () => {
    expect(() => tenantIsolationStatements('t; DROP TABLE x')).toThrow(
      RelationalTenancyError,
    );
    expect(tenantIsolationStatements('vector_embeddings').join('\n')).toMatch(
      /FORCE ROW LEVEL SECURITY/,
    );
  });
});

describe('postgresPoolConfig', () => {
  const config = (env: Record<string, unknown>) =>
    ({
      get: (k: string) => env[k],
      getOrThrow: (k: string) => env[k],
    }) as never;
  const credentials = { username: 'u', password: 'p' };

  it('verifies the server certificate whenever TLS is on', () => {
    expect(
      postgresPoolConfig(config({ POSTGRES_SSL: 'false' }), credentials, null)
        .ssl,
    ).toBe(false);
    expect(
      postgresPoolConfig(
        config({ POSTGRES_SSL: 'true', POSTGRES_SSL_CA: 'a\\nb' }),
        credentials,
        null,
      ).ssl,
    ).toEqual({ rejectUnauthorized: true, ca: 'a\nb' });
  });

  it('retires connections before the lease of their credentials ends', () => {
    expect(
      postgresPoolConfig(config({}), credentials, 3600).maxLifetimeSeconds,
    ).toBe(1200);
    expect(
      postgresPoolConfig(config({}), credentials, null),
    ).not.toHaveProperty('maxLifetimeSeconds');
  });
});
