import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import mongoose from 'mongoose';
import { register } from 'prom-client';
import {
  POOL_WAIT_METRIC,
  measureMongoPool,
} from '../../src/infrastructure/connections/pool-metrics';
import { MongooseDocumentsAdapter } from '../../src/infrastructure/documents/adapters/mongoose/mongoose-documents.adapter';
import { describeDocumentsPort } from '../../src/infrastructure/documents/__tests__/documents.conformance';
import { describeWithDocker } from '../support/docker';

jest.setTimeout(240_000);

describeWithDocker('Documents conformance (mongodb)')(
  'Documents conformance (mongodb)',
  () => {
    let mongo: StartedMongoDBContainer;

    beforeAll(async () => {
      mongo = await new MongoDBContainer('mongo:7').start();
    });

    afterAll(async () => {
      await mongo?.stop();
    });

    describeDocumentsPort('mongoose', {
      make: async () => {
        const connection = await mongoose
          .createConnection(mongo.getConnectionString(), {
            directConnection: true,
            dbName: 'conformance',
          })
          .asPromise();
        return {
          port: new MongooseDocumentsAdapter(connection),
          connection,
        };
      },
      teardown: async ({ connection }) => {
        await connection.close();
      },
    });

    it('measures the wait for a pool connection', async () => {
      const connection = await mongoose
        .createConnection(mongo.getConnectionString(), {
          directConnection: true,
          maxPoolSize: 1,
        })
        .asPromise();
      measureMongoPool(connection.getClient());

      await Promise.all([
        connection.db!.command({ ping: 1 }),
        connection.db!.command({ ping: 1 }),
      ]);
      await connection.close();

      const { values } = await register
        .getSingleMetric(POOL_WAIT_METRIC)!
        .get();
      const count = values.find(
        (v) =>
          (v as { metricName?: string }).metricName ===
            `${POOL_WAIT_METRIC}_count` && v.labels.pool === 'mongodb',
      );
      expect(count?.value).toBeGreaterThanOrEqual(2);
    });
  },
);
