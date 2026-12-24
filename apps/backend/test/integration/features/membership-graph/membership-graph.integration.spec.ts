import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import type { Model } from 'mongoose';
import { UserRepository } from '../../../../src/foundation/user/repositories/user.repository';
import { User } from '../../../../src/foundation/user/schemas/user.schema';
import { UserProjectionService } from '../../../../src/foundation/user/services/user-projection.service';
import { UserReadModels } from '../../../../src/foundation/user/services/user-read-models.service';
import { toTenantId } from '../../../../src/kernel/keyspace';
import { Neo4jGraphDriver } from '../../../../src/infrastructure/graph/adapters/neo4j/neo4j-graph.driver';
import { neo4jMigrations } from '../../../../src/infrastructure/migrations/adapters/neo4j-migrations';
import { GraphClient } from '../../../../src/infrastructure/graph/graph.client';
import { MembershipGraphService } from '../../../../src/features/membership-graph/services/membership-graph.service';
import type { MigrationStore } from '../../../../src/infrastructure/migrations/migrations';
import { describeWithDocker } from '../../../support/docker';
import { USER_MODELS, USER_STORE } from '../../../support/user-store';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../../../support/containers';

jest.setTimeout(240_000);

const PASSWORD = 'tropis_dev_password';

describeWithDocker('Membership graph (neo4j)')(
  'Membership graph projection (neo4j)',
  () => {
    let container: StartedContainer;
    let graph: GraphClient;
    let membership: MembershipGraphService;
    let migrations: MigrationStore;
    let firstRun: string[];
    const acme = toTenantId('mg-acme');
    const globex = toTenantId('mg-globex');
    // Its own tenant, so the membership lists the other cases assert stay exact.
    const race = toTenantId('mg-race');

    beforeAll(async () => {
      container = startContainer({
        image: 'neo4j:5-community',
        label: 'neo4j',
        ports: [7687],
        env: { NEO4J_AUTH: `neo4j/${PASSWORD}` },
      });
      const server = {
        uri: `bolt://${container.host}:${container.port(7687)}`,
        user: 'neo4j',
        password: PASSWORD,
      };
      graph = new GraphClient(new Neo4jGraphDriver(server));
      await readyOrStop(container, () =>
        waitUntil(
          'neo4j',
          async () => (await graph.health()).status === 'up',
          180_000,
          container,
        ),
      );
      membership = new MembershipGraphService(graph);
      migrations = neo4jMigrations(server);
      firstRun = await migrations.up({ log: () => undefined });
    });

    afterAll(async () => {
      await migrations?.close();
      await graph?.onApplicationShutdown();
      await container?.stop();
    });

    it('has its constraints from the migrations, which run once', async () => {
      expect(firstRun).toEqual(['0001-unique-members']);
      await expect(migrations.up({ log: () => undefined })).resolves.toEqual(
        [],
      );
      await expect(migrations.status()).resolves.toMatchObject({
        applied: firstRun,
        pending: [],
      });
    });

    it('records one user node when the same event is projected concurrently', async () => {
      await Promise.all(
        Array.from({ length: 6 }, () =>
          membership.recordMember(race, { userId: 'twin', invitedBy: 'root' }),
        ),
      );
      const [row] = await graph.read<{ users: number; invites: number }>(
        race,
        `MATCH (u:User {tenantId: $tenantId, id: 'twin'})
         OPTIONAL MATCH (:User {tenantId: $tenantId})-[i:INVITED {tenantId: $tenantId}]->(u)
         RETURN count(DISTINCT u) AS users, count(i) AS invites`,
      );
      expect(row).toEqual({ users: 1, invites: 1 });
    });

    it('projects membership idempotently', async () => {
      await membership.recordMember(acme, { userId: 'root' });
      await membership.recordMember(acme, { userId: 'root' });
      await membership.recordMember(acme, { userId: 'b', invitedBy: 'root' });
      expect(await membership.membersOf(acme)).toEqual(['b', 'root']);
      expect(await membership.membersOf(acme, { limit: 1, offset: 1 })).toEqual(
        ['root'],
      );
    });

    it('walks the invitation chain nearest first, bounded by hops', async () => {
      await membership.recordMember(acme, { userId: 'c', invitedBy: 'b' });
      await membership.recordMember(acme, { userId: 'd', invitedBy: 'c' });
      expect(await membership.invitationChain(acme, 'd')).toEqual([
        'c',
        'b',
        'root',
      ]);
      expect(await membership.invitationChain(acme, 'd', 2)).toEqual([
        'c',
        'b',
      ]);
      expect(await membership.invitationChain(acme, 'root')).toEqual([]);
    });

    it('keeps tenants apart', async () => {
      await membership.recordMember(globex, { userId: 'd', invitedBy: 'x' });
      expect(await membership.membersOf(globex)).toEqual(['d']);
      expect(await membership.invitationChain(globex, 'd')).toEqual(['x']);
      expect(await membership.membersOf(acme)).not.toContain('x');
    });

    it('removes membership but keeps the chain through a removed user', async () => {
      await membership.removeMember(acme, 'c');
      await membership.removeMember(acme, 'c');
      expect(await membership.membersOf(acme)).toEqual(['b', 'd', 'root']);
      expect(await membership.invitationChain(acme, 'd')).toEqual([
        'c',
        'b',
        'root',
      ]);
    });

    it('a late event after the removal does not restore membership', async () => {
      await expect(
        membership.recordMember(acme, { userId: 'c', invitedBy: 'b' }),
      ).resolves.toBe(false);
      expect(await membership.membersOf(acme)).toEqual(['b', 'd', 'root']);
    });

    it('a removal that arrives before the user keeps it out', async () => {
      await membership.removeMember(acme, 'early');
      await expect(
        membership.recordMember(acme, { userId: 'early' }),
      ).resolves.toBe(false);
      expect(await membership.membersOf(acme)).not.toContain('early');
    });

    it('lists whom a member invited, removed ones included', async () => {
      expect(await membership.invitedBy(acme, 'b')).toEqual(['c']);
      expect(await membership.invitedBy(acme, 'd')).toEqual([]);
      expect(await membership.invitedBy(globex, 'b')).toEqual([]);
    });

    describe('rebuilt from the user store', () => {
      const tenant = toTenantId('mg-rebuild');
      let mongo: StartedMongoDBContainer;
      let moduleRef: TestingModule;
      let users: UserRepository;
      let projection: UserProjectionService;

      beforeAll(async () => {
        mongo = await new MongoDBContainer('mongo:7').start();
        moduleRef = await Test.createTestingModule({
          imports: [
            MongooseModule.forRoot(mongo.getConnectionString(), {
              directConnection: true,
            }),
            MongooseModule.forFeature(USER_MODELS),
          ],
          providers: USER_STORE,
        }).compile();
        await moduleRef
          .get<Model<User>>(getModelToken(User.name))
          .syncIndexes();
        await moduleRef.init();
        users = moduleRef.get(UserRepository);
        const readModels = new UserReadModels();
        readModels.register('membership-graph', membership);
        const none = {} as never;
        projection = new UserProjectionService(
          users,
          none,
          none,
          none,
          none,
          none,
          none,
          readModels,
        );
      });

      afterAll(async () => {
        await moduleRef?.close();
        await mongo?.stop();
      });

      const add = async (name: string, invitedBy?: string) => {
        const email = `${name}@example.com`;
        const user = await users.create(tenant, { name, email, invitedBy });
        return user._id.toString();
      };
      const rebuild = () =>
        projection.rebuildPage('membership-graph', tenant, undefined, 100);

      it('is what the events made, twice over, with the removed ones out', async () => {
        // Arrange: ada added ben, ben added chen, chen added dewi; chen is gone.
        const ada = await add('ada');
        const ben = await add('ben', ada);
        const chen = await add('chen', ben);
        const dewi = await add('dewi', chen);
        await users.delete(tenant, chen);
        const expectWhole = async () => {
          expect(await membership.membersOf(tenant)).toEqual([ada, ben, dewi]);
          expect(await membership.invitationChain(tenant, dewi)).toEqual([
            chen,
            ben,
            ada,
          ]);
          expect(await membership.invitedBy(tenant, ben)).toEqual([chen]);
        };

        // Act and assert: into an empty graph, and again over the full one.
        await rebuild();
        await expectWhole();
        await rebuild();
        await expectWhole();
        // The event of a removed user that comes late still changes nothing.
        await expect(
          membership.recordMember(tenant, { userId: chen, invitedBy: ben }),
        ).resolves.toBe(false);
      });
    });
  },
);
