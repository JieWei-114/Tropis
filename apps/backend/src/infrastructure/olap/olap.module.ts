import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { mutualTlsFor } from '../connections/tls';
import { ClickHouseOlapDriver } from './adapters/clickhouse/clickhouse-olap.driver';
import { DisabledOlapAdapter } from './adapters/disabled/disabled-olap.adapter';
import { OlapClient } from './olap.client';
import { OlapHealthIndicator } from './olap.health';
import { OLAP, type OlapAdapterName, type OlapPort } from './olap.port';

/** Provides OLAP (OlapPort), adapter chosen by OLAP_ADAPTER. */
@Module({})
export class OlapModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (OlapModule.root ??= defineCapability<OlapPort, OlapAdapterName>({
      module: OlapModule,
      capability: 'olap',
      token: OLAP,
      selector: 'OLAP_ADAPTER',
      fallback: 'clickhouse',
      adapters: {
        clickhouse: adapter({
          create: (config) => {
            const url = config.getOrThrow<string>('CLICKHOUSE_HOST');
            return new OlapClient(
              new ClickHouseOlapDriver({
                url,
                tls: mutualTlsFor(url, config.get<string>('MTLS_DIR')),
                username: config.getOrThrow<string>('CLICKHOUSE_USER'),
                password: config.get<string>('CLICKHOUSE_PASSWORD', ''),
                database: config.getOrThrow<string>('CLICKHOUSE_DATABASE'),
                maxOpenConnections: Number(
                  config.getOrThrow<number>('CLICKHOUSE_MAX_OPEN_CONNECTIONS'),
                ),
              }),
            );
          },
        }),
        disabled: adapter({ create: () => new DisabledOlapAdapter() }),
      },
      exports: [OlapHealthIndicator],
    }));
  }
}
