import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMigration } from '../adapters/clickhouse-migrations';
import { migrationFiles } from '../migration-files';

describe('migrations', () => {
  // During a rollout the release before still runs, and a rollback brings it
  // back; what it reads must be there. So a migration adds, and what removes
  // comes a release later, saying why nobody misses it.
  it('take nothing away without saying so', () => {
    const REMOVES =
      /\b(DROP (TABLE|COLUMN|DATABASE|CONSTRAINT)|RENAME|TRUNCATE|DELETE FROM)\b|\.(drop\w*|delete\w*|rename)\(|\$(unset|rename)/;
    const SAYS_SO = /^\s*(--|\/\/|\*) (by-hand|contract): \S/m;

    const silent = (['mongo', 'postgres', 'clickhouse', 'neo4j'] as const)
      .flatMap((store) => migrationFiles(store))
      .filter(({ path }) => {
        const [up] = readFileSync(path, 'utf8').split('exports.down');
        const code = up.replace(/\/\*[\s\S]*?\*\/|(--|\/\/).*$/gm, '');
        return REMOVES.test(code) && !SAYS_SO.test(up);
      });

    expect(silent.map(({ id }) => id)).toEqual([]);
  });

  it('are refused when two owners use one id, or one has none', () => {
    const dirs = [0, 1].map(() => mkdtempSync(join(tmpdir(), 'migrations-')));
    dirs.forEach((dir) => writeFileSync(join(dir, '0001-a.sql'), ''));
    expect(() => migrationFiles('clickhouse', dirs)).toThrow(/Two clickhouse/);

    writeFileSync(join(dirs[0], 'fix.sql'), '');
    expect(() => migrationFiles('clickhouse', [dirs[0]])).toThrow(/name a/);
  });

  it('reads statements and directives, not what comments say', () => {
    expect(
      parseMigration(
        '0001-a',
        '-- by-hand: deletes rows\nSELECT 1; -- a; b\n\nSELECT\n  2;\n',
      ),
    ).toEqual({
      id: '0001-a',
      byHand: 'deletes rows',
      onlyIfTable: undefined,
      statements: ['SELECT 1', 'SELECT\n  2'],
    });
  });
});
