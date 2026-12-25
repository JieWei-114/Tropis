import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import mongoose, { type Connection } from 'mongoose';
import { measureMongoPool } from '../../../connections/pool-metrics';
import { mutualTlsFor } from '../../../connections/tls';
import { DOCUMENTS } from '../../documents.port';
import { MongooseDocumentsAdapter } from './mongoose-documents.adapter';
import { CollectionOwnersCheck } from './collection-owners';

/**
 * Server-side limit of every read, aggregation and findOneAnd… (Mongoose sends
 * it as maxTimeMS): the server stops the operation and the caller gets an
 * error, below the RPC deadline (10 s) and the socket timeout, so a slow query
 * is ended by the server instead of leaving it running behind a dropped
 * socket. Mongoose does not send it with updateOne/Many and deleteOne/Many:
 * only the socket timeout ends those, so one that may touch much goes in steps.
 */
export const MONGO_MAX_TIME_MS = 8_000;

/** Options of the root connection; exported for the unit test. */
export function mongooseOptions(config: ConfigService) {
  const nodeEnv = config.getOrThrow<string>('NODE_ENV');
  const uri = config.getOrThrow<string>('MONGODB_URI');
  return {
    uri,
    ...mutualTlsFor(uri, config.get<string>('MTLS_DIR')),
    // Pool sized with RPC_MAX_IN_FLIGHT; a checkout that waits longer than
    // the wait-queue timeout fails fast instead of queueing every caller.
    maxPoolSize: config.getOrThrow<number>('MONGODB_MAX_POOL_SIZE'),
    waitQueueTimeoutMS: config.getOrThrow<number>(
      'MONGODB_WAIT_QUEUE_TIMEOUT_MS',
    ),
    serverSelectionTimeoutMS: 10_000,
    connectTimeoutMS: 3_000,
    // Not an idle timeout: a socket that waits this long for a reply is
    // closed. The only limit of an update or a delete (MONGO_MAX_TIME_MS).
    socketTimeoutMS: 10_000,
    // Stated here rather than left to the URI: acknowledged by a majority
    // (a write survives a failover) and read from the primary (a read sees
    // the caller's own last write).
    writeConcern: { w: 'majority' as const },
    readPreference: 'primary' as const,
    // Indexes are built by the Mongo migrations (migrations/mongo/); only a
    // local stack builds them at boot. Repositories assert the ones they
    // depend on (infrastructure/documents/indexes.ts).
    autoIndex: nodeEnv === 'development' || nodeEnv === 'test',
  };
}

/**
 * MongoDB root connection. Feature modules register their own schemas via
 * MongooseModule.forFeature(); this module owns the connection.
 */
@Module({
  imports: [
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        mongoose.set('maxTimeMS', MONGO_MAX_TIME_MS);
        return mongooseOptions(config);
      },
    }),
  ],
  providers: [
    // Every compiled model writes a collection its unit owns.
    CollectionOwnersCheck,
    {
      provide: DOCUMENTS,
      inject: [getConnectionToken()],
      useFactory: (connection: Connection) => {
        measureMongoPool(connection.getClient());
        return new MongooseDocumentsAdapter(connection);
      },
    },
  ],
  exports: [DOCUMENTS],
})
export class MongooseDocumentsModule {}
