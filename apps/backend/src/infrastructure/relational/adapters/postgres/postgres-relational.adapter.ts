import type { Pool, PoolClient } from 'pg';
import { isTenantId, type TenantId } from '../../../../kernel/keyspace';
import { probeCapability, type CapabilityHealth } from '../../../capability';
import {
  RELATIONAL_TENANT_ROLE,
  RELATIONAL_TENANT_SETTING,
  type RelationalPort,
  type RelationalQueryable,
  type RelationalRow,
} from '../../relational.port';

const TABLE_NAME = /^[a-z_][a-z0-9_]*$/;

export class RelationalTenancyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RelationalTenancyError';
  }
}

/** The DDL that puts one table under tenant row-level security. */
export function tenantIsolationStatements(table: string): string[] {
  if (!TABLE_NAME.test(table)) {
    throw new RelationalTenancyError(
      `Invalid table name ${JSON.stringify(table)}`,
    );
  }
  const role = RELATIONAL_TENANT_ROLE;
  const predicate = `tenant_id = current_setting('${RELATIONAL_TENANT_SETTING}', true)`;
  return [
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
         CREATE ROLE ${role} NOLOGIN;
       END IF;
     END $$`,
    `DO $$ BEGIN
       IF NOT pg_has_role(current_user, '${role}', 'MEMBER') THEN
         EXECUTE 'GRANT ${role} TO ' || quote_ident(current_user);
       END IF;
     END $$`,
    `GRANT USAGE ON SCHEMA public TO ${role}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ${table} TO ${role}`,
    `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`,
    `DO $$ BEGIN
       IF NOT EXISTS (
         SELECT 1 FROM pg_policies
         WHERE schemaname = 'public' AND tablename = '${table}' AND policyname = 'tenant_isolation'
       ) THEN
         CREATE POLICY tenant_isolation ON ${table}
           USING (${predicate}) WITH CHECK (${predicate});
       END IF;
     END $$`,
  ];
}

async function rows<T>(
  on: Pool | PoolClient,
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  return (await on.query(sql, params)).rows as T[];
}

/** RelationalPort over a node-postgres pool. */
export class PostgresRelationalAdapter implements RelationalPort {
  constructor(private readonly pool: Pool) {}

  query<T extends RelationalRow = RelationalRow>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]> {
    return rows<T>(this.pool, sql, params);
  }

  async withTenant<T>(
    tenantId: TenantId,
    fn: (tx: RelationalQueryable) => Promise<T>,
  ): Promise<T> {
    if (!isTenantId(tenantId)) {
      throw new RelationalTenancyError(
        `Invalid tenant id ${JSON.stringify(tenantId)}`,
      );
    }
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      // Tenant setting and role in one round trip; set_config('role', …,
      // true) is SET LOCAL ROLE, ended by the transaction like the setting.
      await client.query(
        `SELECT set_config($1, $2, true), set_config('role', $3, true)`,
        [RELATIONAL_TENANT_SETTING, tenantId, RELATIONAL_TENANT_ROLE],
      );
      const result = await fn({
        query: <R extends RelationalRow = RelationalRow>(
          sql: string,
          params?: unknown[],
        ) => rows<R>(client, sql, params),
      });
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch((failure: Error) => {
        broken = failure;
      });
      throw err;
    } finally {
      // A connection that could not roll back may still be inside the
      // tenant's transaction: it is closed, never handed to the next caller.
      client.release(broken);
    }
  }

  async enableTenantIsolation(table: string): Promise<void> {
    for (const sql of tenantIsolationStatements(table)) {
      await this.pool.query(sql);
    }
  }

  health(): Promise<CapabilityHealth> {
    return probeCapability('postgres', () => this.pool.query('SELECT 1'));
  }
}
