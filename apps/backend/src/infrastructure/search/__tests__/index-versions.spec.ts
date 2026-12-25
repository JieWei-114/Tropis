import type { SearchFieldMapping } from '../search.port';
import { ElasticsearchSearchDriver } from '../adapters/elasticsearch/elasticsearch-search.driver';

type Fields = Record<string, SearchFieldMapping>;
type Action = {
  remove_index?: { index: string };
  add?: { index: string; alias: string };
};
const FIELDS = {
  tenantId: { type: 'keyword' },
  name: { type: 'text' },
} as Fields;

/** As much of Elasticsearch as versions need: indexes, one alias, documents. */
function cluster() {
  const indexes = new Map<string, { fields: Fields; docs: Set<string> }>();
  const aliases = new Map<string, string>();
  const at = (name: string) => indexes.get(aliases.get(name) ?? name);
  const refused = new Set<string>();
  const client = {
    index: ({ index, id }: { index: string; id: string }) => {
      if (refused.has(index)) {
        return Promise.reject(
          Object.assign(new Error('mapper_parsing'), { statusCode: 400 }),
        );
      }
      return Promise.resolve(at(index)!.docs.add(id));
    },
    delete: ({ index, id }: { index: string; id: string }) =>
      Promise.resolve(at(index)!.docs.delete(id)),
    indices: {
      exists: ({ index }: { index: string }) => Promise.resolve(!!at(index)),
      create: (made: {
        index: string;
        mappings: { properties: Fields };
        aliases?: object;
      }) => {
        const { index, mappings } = made;
        indexes.set(index, { fields: mappings.properties, docs: new Set() });
        for (const name of Object.keys(made.aliases ?? {})) {
          aliases.set(name, index);
        }
        return Promise.resolve();
      },
      putMapping: () => Promise.resolve(),
      getMapping: ({ index }: { index: string }) =>
        Promise.resolve({
          [index]: { mappings: { properties: at(index)!.fields } },
        }),
      getAlias: ({ name }: { name: string }) =>
        Promise.resolve(
          aliases.has(name)
            ? { [aliases.get(name)!]: {} }
            : { error: 'missing', status: 404 },
        ),
      refresh: () => Promise.resolve(),
      updateAliases: ({ actions }: { actions: Action[] }) => {
        for (const { remove_index, add } of actions) {
          if (remove_index) indexes.delete(remove_index.index);
          if (add) aliases.set(add.alias, add.index);
        }
        return Promise.resolve();
      },
    },
  };
  const backend = async (version: number, fields = FIELDS) => {
    const driver = new ElasticsearchSearchDriver(
      { node: 'http://unused' },
      client as never,
    );
    await driver.ensureIndex('users', { version, fields });
    return driver;
  };
  return {
    indexes,
    aliases,
    refused,
    backend,
    docs: (n: string) => at(n)?.docs,
  };
}

describe('the versions of a search index', () => {
  it('writes to both until the new one is published, then drops the old', async () => {
    const es = cluster();
    await (await es.backend(1)).put('users', 'ada', {});

    const next = await es.backend(2);
    await next.put('users', 'bob', {});

    // Queries still read version 1, which misses nothing meanwhile.
    expect(es.aliases.get('users')).toBe('users_v1');
    expect([...es.docs('users_v1')!]).toEqual(['ada', 'bob']);
    expect([...es.docs('users_v2')!]).toEqual(['bob']);

    await next.publishIndex('users');

    expect(es.aliases.get('users')).toBe('users_v2');
    expect([...es.indexes.keys()]).toEqual(['users_v2']);
  });

  it('deletes a user from both', async () => {
    const es = cluster();
    await (await es.backend(1)).put('users', 'ada', {});
    const next = await es.backend(2);
    await next.put('users', 'ada', {});

    await next.delete('users', 'ada');

    expect(es.docs('users_v1')!.size + es.docs('users_v2')!.size).toBe(0);
  });

  it('is not held back by an old version that refuses a document', async () => {
    const es = cluster();
    await es.backend(1);
    const next = await es.backend(2);
    es.refused.add('users');

    await next.put('users', 'ada', {});

    expect(es.docs('users_v2')!.has('ada')).toBe(true);
  });

  // `acme` would match inside `acme-corp`: another tenant's users.
  it('refuses an index that would match a tenant by its words', async () => {
    await expect(
      cluster().backend(1, { ...FIELDS, tenantId: { type: 'text' } } as Fields),
    ).rejects.toThrow('not keyword');
  });
});
