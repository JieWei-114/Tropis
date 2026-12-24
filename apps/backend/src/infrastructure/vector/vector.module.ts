import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { RelationalModule } from '../relational/relational.module';
import { RELATIONAL, type RelationalPort } from '../relational/relational.port';
import { DisabledVectorAdapter } from './adapters/disabled/disabled-vector.adapter';
import { PgvectorVectorDriver } from './adapters/pgvector/pgvector-vector.driver';
import { VectorClient } from './vector.client';
import { VectorHealthIndicator } from './vector.health';
import { VECTOR, type VectorAdapterName, type VectorPort } from './vector.port';

/**
 * Provides VECTOR (VectorPort), adapter chosen by VECTOR_ADAPTER. The
 * pgvector adapter runs on the relational capability's connection, which is
 * imported only when pgvector is selected.
 */
@Module({})
export class VectorModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (VectorModule.root ??= defineCapability<
      VectorPort,
      VectorAdapterName
    >({
      module: VectorModule,
      capability: 'vector',
      token: VECTOR,
      selector: 'VECTOR_ADAPTER',
      fallback: 'pgvector',
      adapters: {
        pgvector: adapter({
          connection: RelationalModule.forRoot(),
          inject: [RELATIONAL],
          create: (_config, relational: RelationalPort) =>
            new VectorClient(new PgvectorVectorDriver(relational)),
        }),
        disabled: adapter({ create: () => new DisabledVectorAdapter() }),
      },
      exports: [VectorHealthIndicator],
    }));
  }
}
