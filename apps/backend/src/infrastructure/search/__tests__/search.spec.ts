import { toTenantId } from '../../../kernel/keyspace';
import { CapabilityDisabledError } from '../../capability';
import { DisabledSearchAdapter } from '../adapters/disabled/disabled-search.adapter';
import { ElasticsearchSearchDriver } from '../adapters/elasticsearch/elasticsearch-search.driver';
import { SearchClient } from '../search.client';
import type { SearchPort } from '../search.port';
import { InMemorySearchDriver } from './in-memory-search.driver';
import { describeSearchPort } from './search.conformance';

describeSearchPort('SearchClient over in-memory driver', {
  make: () => new SearchClient(new InMemorySearchDriver()),
});

describe('SearchClient', () => {
  const T = toTenantId('acme');

  it('ensures the index with the declared mapping before the first write', async () => {
    const driver = new InMemorySearchDriver();
    const ensure = jest.spyOn(driver, 'ensureIndex');
    const put = jest.spyOn(driver, 'put');
    ensure.mockRejectedValueOnce(new Error('down'));
    const client = new SearchClient(driver);
    await expect(
      client.ensureIndex('users', {
        version: 2,
        fields: { name: { type: 'text' } },
      }),
    ).rejects.toThrow('down');

    await client.index(T, 'users', 'u1', { name: 'a' });
    await client.index(T, 'users', 'u2', { name: 'b' });

    expect(ensure).toHaveBeenCalledTimes(2);
    expect(ensure).toHaveBeenLastCalledWith('users', {
      version: 2,
      fields: { name: { type: 'text' }, tenantId: { type: 'keyword' } },
    });
    expect(ensure.mock.invocationCallOrder[1]).toBeLessThan(
      put.mock.invocationCallOrder[0],
    );
  });

  it('maps the tenant field on a write to an index never declared', async () => {
    const driver = new InMemorySearchDriver();
    const ensure = jest.spyOn(driver, 'ensureIndex');
    await new SearchClient(driver).index(T, 'notes', 'n1', { text: 'x' });
    expect(ensure).toHaveBeenCalledWith('notes', {
      version: 1,
      fields: { tenantId: { type: 'keyword' } },
    });
  });

  it('does not write when the index cannot be ensured', async () => {
    const driver = new InMemorySearchDriver();
    jest.spyOn(driver, 'ensureIndex').mockRejectedValue(new Error('refused'));
    const put = jest.spyOn(driver, 'put');
    await expect(
      new SearchClient(driver).index(T, 'users', 'u1', { name: 'a' }),
    ).rejects.toThrow('refused');
    expect(put).not.toHaveBeenCalled();
  });

  it('rejects a malformed tenant id', async () => {
    await expect(
      new SearchClient(new InMemorySearchDriver()).query(
        'a:b' as never,
        'users',
        'x',
        { fields: ['name'] },
      ),
    ).rejects.toThrow(/Invalid tenant id/);
  });
});

describe('ElasticsearchSearchDriver', () => {
  const es = {
    info: jest.fn(),
    ping: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
    index: jest.fn(),
    search: jest.fn(),
    delete: jest.fn(),
  };
  const driver = new ElasticsearchSearchDriver(
    { node: 'http://unused' },
    es as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('neither fails boot nor reports up when the cluster is unreachable', async () => {
    es.info.mockRejectedValue(new Error('ECONNREFUSED'));
    es.ping.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(driver.onModuleInit()).resolves.toBeUndefined();
    await expect(driver.health()).resolves.toMatchObject({ status: 'down' });
  });

  it('filters the query on the tenant field', async () => {
    es.search.mockResolvedValue({
      hits: { hits: [{ _source: { id: '1' } }], total: { value: 1 } },
    });

    const result = await driver.search('users', {
      text: 'ali',
      fields: ['name^2'],
      fuzzy: true,
      from: 0,
      size: 5,
      filter: { field: 'tenantId', value: 'acme' },
    });

    expect(es.search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: {
          bool: {
            must: {
              multi_match: {
                query: 'ali',
                fields: ['name^2'],
                lenient: true,
                fuzziness: 'AUTO',
              },
            },
            filter: { term: { tenantId: 'acme' } },
          },
        },
      }),
    );
    expect(result).toEqual({ hits: [{ id: '1' }], total: 1 });
  });

  it('treats a delete of a missing document as success', async () => {
    await driver.delete('users', 'acme:1');
    expect(es.delete).toHaveBeenCalledWith(
      { index: 'users', id: 'acme:1' },
      { ignore: [404] },
    );
  });
});

describe('DisabledSearchAdapter', () => {
  it('rejects calls and reports disabled', async () => {
    const adapter: SearchPort = new DisabledSearchAdapter();
    await expect(
      adapter.query(toTenantId('acme'), 'users', 'x', { fields: ['n'] }),
    ).rejects.toBeInstanceOf(CapabilityDisabledError);
    await expect(adapter.health()).resolves.toMatchObject({
      status: 'disabled',
    });
  });
});
