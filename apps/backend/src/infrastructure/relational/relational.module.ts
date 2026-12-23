import { DynamicModule, Module } from '@nestjs/common';
import { PostgresRelationalModule } from './adapters/postgres/postgres-relational.module';
import { RelationalHealthIndicator } from './relational.health';

/**
 * Provides RELATIONAL (RelationalPort) over one node-postgres pool, the only
 * adapter; a role opens the pool only when a module it
 * runs imports this (the vector capability's pgvector adapter does).
 */
@Module({})
export class RelationalModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (RelationalModule.root ??= {
      module: RelationalModule,
      imports: [PostgresRelationalModule],
      providers: [RelationalHealthIndicator],
      exports: [PostgresRelationalModule, RelationalHealthIndicator],
    });
  }
}
