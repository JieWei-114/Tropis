import { Client } from '@elastic/elasticsearch';
import { ElasticsearchSearchDriver } from '../../src/infrastructure/search/adapters/elasticsearch/elasticsearch-search.driver';
import { SearchClient } from '../../src/infrastructure/search/search.client';
import { toTenantId } from '../../src/kernel/keyspace';
import { describeSearchPort } from '../../src/infrastructure/search/__tests__/search.conformance';
import { describeWithDocker } from '../support/docker';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../support/containers';

jest.setTimeout(240_000);

describeWithDocker('Search conformance (elasticsearch)')(
  'Search conformance (elasticsearch)',
  () => {
    let container: StartedContainer;
    let es: Client;
    let search: SearchClient;

    beforeAll(async () => {
      container = startContainer({
        image: 'docker.elastic.co/elasticsearch/elasticsearch:8.13.4',
        label: 'elasticsearch',
        ports: [9200],
        env: {
          'discovery.type': 'single-node',
          'xpack.security.enabled': 'false',
          ES_JAVA_OPTS: '-Xms512m -Xmx512m',
        },
      });
      es = new Client({
        node: `http://${container.host}:${container.port(9200)}`,
      });
      await readyOrStop(container, () =>
        waitUntil(
          'elasticsearch',
          async () => {
            const health = await es.cluster.health({
              wait_for_status: 'yellow',
              timeout: '5s',
            });
            return health.status !== 'red';
          },
          180_000,
          container,
        ),
      );
      search = new SearchClient(
        new ElasticsearchSearchDriver({ node: 'unused' }, es),
      );
    });

    afterAll(async () => {
      await es?.close();
      await container?.stop();
    });

    describeSearchPort('elasticsearch', {
      make: () => search,
      refresh: async (index) => {
        await es.indices.refresh({ index });
      },
    });

    // Each client is a process of its own, as a rollout has them.
    describe('index versions', () => {
      const acme = toTenantId('acme');
      const fresh = () =>
        new SearchClient(new ElasticsearchSearchDriver({ node: 'unused' }, es));
      const v1 = {
        version: 1,
        fields: {
          name: { type: 'text' as const },
          age: { type: 'integer' as const },
        },
      };
      // `age` becomes text, which no index can take in place.
      const v2 = {
        version: 2,
        fields: {
          name: { type: 'text' as const },
          age: { type: 'text' as const },
        },
      };
      const find = async (
        client: SearchClient,
        index: string,
        text: string,
      ) => {
        await es.indices.refresh({ index: `${index}*` });
        const { hits } = await client.query<{ id: string }>(acme, index, text, {
          fields: ['name', 'age'],
        });
        return hits.map((h) => h.id).sort();
      };

      it('takes a new field without a new version', async () => {
        const index = `add-${Date.now()}`;
        await fresh().ensureIndex(index, v1);
        await fresh().ensureIndex(index, {
          version: 1,
          fields: { ...v1.fields, email: { type: 'keyword' } },
        });
        const mapping = await es.indices.getMapping({ index });
        expect(mapping[`${index}_v1`].mappings.properties?.email).toEqual({
          type: 'keyword',
        });
      });

      it('replaces the plain index of an older installation, losing no write', async () => {
        // Arrange: how releases before versions left it.
        const index = `plain-${Date.now()}`;
        await es.indices.create({
          index,
          mappings: { properties: { tenantId: { type: 'keyword' } } },
        });
        for (const id of ['old', 'gone']) {
          await es.index({
            index,
            id: `acme:${id}`,
            document: { id, name: 'ada', tenantId: 'acme' },
          });
        }

        // Act: queries stay on the old one while the new one is filled.
        const client = fresh();
        await client.ensureIndex(index, v1);
        expect(await find(client, index, 'ada')).toEqual(['gone', 'old']);
        await client.index(acme, index, 'during', {
          id: 'during',
          name: 'ada',
        });
        await client.remove(acme, index, 'gone');
        expect(await find(client, index, 'ada')).toEqual(['during', 'old']);
        await client.index(acme, index, 'old', { id: 'old', name: 'ada' }); // the rebuild
        await client.publishIndex(index);

        // Assert
        expect(await find(client, index, 'ada')).toEqual(['during', 'old']);
        expect(Object.keys(await es.indices.getAlias({ name: index }))).toEqual(
          [`${index}_v1`],
        );
      });

      it('moves to the next version, writes of every process included', async () => {
        // Arrange
        const index = `next-${Date.now()}`;
        const before = fresh();
        await before.ensureIndex(index, v1);
        await before.index(acme, index, 'a', { id: 'a', name: 'ada', age: 1 });
        const after = fresh();
        await after.ensureIndex(index, v2);

        // Act: the old mapping refuses this one, the new one must have it.
        await after.index(acme, index, 'b', {
          id: 'b',
          name: 'ada',
          age: 'old',
        });
        expect(await find(after, index, 'ada')).toEqual(['a']);
        await after.index(acme, index, 'a', { id: 'a', name: 'ada', age: '1' });
        await after.publishIndex(index);
        await after.publishIndex(index); // a second run changes nothing
        // A process of the release before that is still there.
        await before.index(acme, index, 'c', { id: 'c', name: 'ada', age: 3 });

        // Assert
        expect(await find(after, index, 'ada')).toEqual(['a', 'b', 'c']);
        expect(await find(before, index, 'old')).toEqual(['b']);
        expect(await es.indices.exists({ index: `${index}_v1` })).toBe(false);
      });
    });

    describe('tenant fence', () => {
      const acme = toTenantId('acme');
      const acmeCorp = toTenantId('acme-corp');

      it('maps tenantId as a keyword on a write to an index never ensured', async () => {
        const index = `fence-${Date.now()}`;
        const fresh = new SearchClient(
          new ElasticsearchSearchDriver({ node: 'unused' }, es),
        );
        await fresh.index(acmeCorp, index, 'u1', { id: 'u1', name: 'alpha' });
        await es.indices.refresh({ index });

        const leaked = await fresh.query(acme, index, 'alpha', {
          fields: ['name'],
        });
        expect(leaked.total).toBe(0);
        const own = await fresh.query(acmeCorp, index, 'alpha', {
          fields: ['name'],
        });
        expect(own.total).toBe(1);
      });

      it('refuses writes to an index whose tenantId is not a keyword', async () => {
        const index = `fence-text-${Date.now()}`;
        await es.indices.create({
          index,
          mappings: { properties: { tenantId: { type: 'text' } } },
        });
        const fresh = new SearchClient(
          new ElasticsearchSearchDriver({ node: 'unused' }, es),
        );
        await expect(
          fresh.index(acme, index, 'u1', { id: 'u1', name: 'alpha' }),
        ).rejects.toThrow(/tenantId/);
        expect((await es.count({ index })).count).toBe(0);
      });

      it('never maps a dynamically added tenant-like field as text', async () => {
        const index = `fence-dyn-${Date.now()}`;
        await search.ensureIndex(index, {
          version: 1,
          fields: { name: { type: 'text' } },
        });
        await search.index(acme, index, 'u1', { name: 'alpha', note: 'x' });
        const mapping = await es.indices.getMapping({ index });
        expect(
          mapping[`${index}_v1`].mappings.properties?.tenantId,
        ).toMatchObject({
          type: 'keyword',
        });
      });
    });
  },
);
