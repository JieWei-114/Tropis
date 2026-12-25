import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { DisabledWarehouseAdapter } from './adapters/disabled/disabled-warehouse.adapter';
import { TrinoWarehouseAdapter } from './adapters/trino/trino-warehouse.adapter';
import { WarehouseHealthIndicator } from './warehouse.health';
import {
  WAREHOUSE,
  type WarehouseAdapterName,
  type WarehousePort,
} from './warehouse.port';

/** Provides WAREHOUSE (WarehousePort), adapter chosen by WAREHOUSE_ADAPTER. */
@Module({})
export class WarehouseModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (WarehouseModule.root ??= defineCapability<
      WarehousePort,
      WarehouseAdapterName
    >({
      module: WarehouseModule,
      capability: 'warehouse',
      token: WAREHOUSE,
      selector: 'WAREHOUSE_ADAPTER',
      fallback: 'disabled',
      adapters: {
        trino: adapter({
          create: (config) =>
            new TrinoWarehouseAdapter({
              url: config.getOrThrow<string>('TRINO_URL').replace(/\/+$/, ''),
              user: 'tropis',
            }),
        }),
        disabled: adapter({ create: () => new DisabledWarehouseAdapter() }),
      },
      exports: [WarehouseHealthIndicator],
    }));
  }
}
