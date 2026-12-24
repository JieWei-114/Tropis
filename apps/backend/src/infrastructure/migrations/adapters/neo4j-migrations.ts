import { readFileSync } from 'node:fs';
import {
  Neo4jGraphDriver,
  type Neo4jGraphOptions,
} from '../../graph/adapters/neo4j/neo4j-graph.driver';
import { migrationFiles } from '../migration-files';
import type { MigrationStatus, MigrationStore } from '../migrations';

/** The statements of a file, each ended by a `;`, without its comments. */
export function cypherStatements(cypher: string): string[] {
  return cypher
    .replace(/^\s*\/\/.*$/gm, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
}

/** What ran is recorded as `(:SchemaMigration {id})` nodes. */
export function neo4jMigrations(options: Neo4jGraphOptions): MigrationStore {
  const driver = new Neo4jGraphDriver(options);

  const status = async (): Promise<MigrationStatus> => {
    const applied = (
      await driver.run(
        'read',
        'MATCH (m:SchemaMigration) RETURN DISTINCT m.id AS id ORDER BY id',
        {},
      )
    ).map((row) => String(row.id));
    return {
      applied,
      pending: migrationFiles('neo4j')
        .map(({ id }) => id)
        .filter((id) => !applied.includes(id)),
      byHand: [],
    };
  };

  return {
    name: 'neo4j',
    status,
    up: async ({ log }) => {
      const { pending } = await status();
      for (const { id, path } of migrationFiles('neo4j')) {
        if (!pending.includes(id)) continue;
        log(id);
        // One transaction each: Neo4j refuses schema and data in the same one.
        for (const cypher of cypherStatements(readFileSync(path, 'utf8'))) {
          await driver.run('write', cypher, {});
        }
        await driver.run(
          'write',
          `MERGE (m:SchemaMigration {id: $id})
           ON CREATE SET m.appliedAt = datetime()`,
          { id },
        );
      }
      return pending;
    },
    close: () => driver.close(),
  };
}
