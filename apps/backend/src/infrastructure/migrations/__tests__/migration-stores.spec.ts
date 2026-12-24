import { createClient } from '@clickhouse/client';
import { clickhouseMigrations } from '../adapters/clickhouse-migrations';
import {
  migrationStatus,
  runMongoMigrations,
  type LoadedMigration,
} from '../adapters/mongo-migrations';
import { migrate } from '../migrations';
import { ensureIndex } from '../mongo-step';
import { migrationFiles } from '../migration-files';

jest.mock('@clickhouse/client', () => ({ createClient: jest.fn() }));

/** Mongo as far as the runner uses it: the record of what ran. */
function mongoWith(...applied: string[]) {
  const records = new Set(applied);
  const db = {
    collection: () => ({
      find: () => ({
        sort: () => ({
          toArray: () =>
            Promise.resolve([...records].sort().map((_id) => ({ _id }))),
        }),
      }),
      updateOne: ({ _id }: { _id: string }) =>
        Promise.resolve(records.add(_id)),
    }),
  };
  return { db: db as never, records };
}

const step = (id: string, up = jest.fn()): LoadedMigration => ({
  id,
  description: id,
  up,
});

describe('Mongo migrations', () => {
  it('runs what is pending, in order, and records it', async () => {
    const { db } = mongoWith('0001-a');
    const steps = [step('0001-a'), step('0002-b'), step('0003-c')];

    await expect(runMongoMigrations(db, steps)).resolves.toEqual([
      '0002-b',
      '0003-c',
    ]);
    expect(steps[0].up).not.toHaveBeenCalled();
    expect(await migrationStatus(db, steps)).toMatchObject({ pending: [] });
  });

  it('stops at a failure, and the next run starts there', async () => {
    const { db } = mongoWith();
    const failing = jest.fn().mockRejectedValueOnce(new Error('disk full'));
    const steps = [step('0001-a'), step('0002-b', failing), step('0003-c')];

    await expect(runMongoMigrations(db, steps)).rejects.toThrow('disk full');
    expect(steps[2].up).not.toHaveBeenCalled();
    await expect(runMongoMigrations(db, steps)).resolves.toEqual([
      '0002-b',
      '0003-c',
    ]);
  });
});

describe('ensureIndex', () => {
  const spec = { name: 'by_email', key: { email: 1 }, unique: true } as const;
  const withIndexes = (list: () => Promise<unknown>) => {
    const createIndex = jest.fn();
    const db = {
      collection: () => ({
        listIndexes: () => ({ toArray: list }),
        createIndex,
      }),
    };
    return { db: db as never, createIndex };
  };

  it('creates the index, also on a collection nobody wrote to yet', async () => {
    const missing = Object.assign(new Error('ns not found'), { code: 26 });
    const { db, createIndex } = withIndexes(() => Promise.reject(missing));

    await expect(ensureIndex(db, 'users', spec)).resolves.toBe('created');
    expect(createIndex).toHaveBeenCalledWith(
      { email: 1 },
      { name: 'by_email', unique: true },
    );
  });

  it('keeps one that serves, whatever its name', async () => {
    const { db, createIndex } = withIndexes(() =>
      Promise.resolve([{ name: 'email_1', key: { email: 1 }, unique: true }]),
    );

    await expect(ensureIndex(db, 'users', spec)).resolves.toBe('exists');
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('leaves one of its name and another shape to a person', async () => {
    const { db, createIndex } = withIndexes(() =>
      Promise.resolve([{ name: 'by_email', key: { email: 1 } }]),
    );

    await expect(ensureIndex(db, 'users', spec)).rejects.toThrow(/by hand/);
    expect(createIndex).not.toHaveBeenCalled();
  });
});

describe('ClickHouse migrations', () => {
  const RECORD = 'logs.schema_migrations';

  /** A server with these tables, and with every migration but `pending` applied. */
  async function storeWith(pending: string[], tables: string[] = []) {
    const applied = new Set(
      migrationFiles('clickhouse')
        .map(({ id }) => id)
        .filter((id) => !pending.includes(id)),
    );
    const ran: string[] = [];
    const answer = (query: string): unknown[] => {
      const table = /^EXISTS TABLE (\S+)/.exec(query)?.[1];
      if (table) {
        return [{ result: [RECORD, ...tables].includes(table) ? 1 : 0 }];
      }
      return [...applied].map((id) => ({ id }));
    };
    jest.mocked(createClient).mockReturnValue({
      command: ({ query }: { query: string }) => {
        // Not what `up` makes for its own record.
        const own = query.includes(RECORD) || query.endsWith('EXISTS logs');
        if (!own) ran.push(query);
        return Promise.resolve();
      },
      query: ({ query }: { query: string }) =>
        Promise.resolve({ json: () => Promise.resolve(answer(query)) }),
      insert: ({ values }: { values: { id: string }[] }) =>
        Promise.resolve(values.forEach(({ id }) => applied.add(id))),
      close: () => Promise.resolve(),
    } as never);
    const store = await clickhouseMigrations({
      url: 'http://clickhouse',
      username: 'migrate',
      password: '',
    });
    return { store, ran, applied };
  }

  const BY_HAND = '0004-tracking-retention';
  const ITS_TABLE = 'logs.analytics_events';

  it('leaves one that deletes to an operator, who names it', async () => {
    const { store, ran, applied } = await storeWith([BY_HAND], [ITS_TABLE]);

    await migrate([store]);
    expect(ran).toEqual([]);
    expect(applied.has(BY_HAND)).toBe(false);

    await migrate([store], [BY_HAND]);
    expect(ran).not.toEqual([]);
    expect(applied.has(BY_HAND)).toBe(true);
  });

  it('only records one for a table this install never had', async () => {
    const { store, ran, applied } = await storeWith([BY_HAND]);

    await migrate([store]);
    expect(ran).toEqual([]);
    expect(applied.has(BY_HAND)).toBe(true);
  });

  it('refuses a name that nothing pending has', async () => {
    const { store } = await storeWith([]);

    await expect(migrate([store], ['0004-typo'])).rejects.toThrow('0004-typo');
  });
});
