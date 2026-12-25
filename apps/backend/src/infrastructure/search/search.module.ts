import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { mutualTlsFor } from '../connections/tls';
import { DisabledSearchAdapter } from './adapters/disabled/disabled-search.adapter';
import { ElasticsearchSearchDriver } from './adapters/elasticsearch/elasticsearch-search.driver';
import { SearchClient } from './search.client';
import { SearchHealthIndicator } from './search.health';
import { SEARCH, type SearchAdapterName, type SearchPort } from './search.port';

/** Provides SEARCH (SearchPort), adapter chosen by SEARCH_ADAPTER. */
@Module({})
export class SearchModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (SearchModule.root ??= defineCapability<
      SearchPort,
      SearchAdapterName
    >({
      module: SearchModule,
      capability: 'search',
      token: SEARCH,
      selector: 'SEARCH_ADAPTER',
      fallback: 'elasticsearch',
      adapters: {
        elasticsearch: adapter({
          create: (config) => {
            const node = config.getOrThrow<string>('ELASTICSEARCH_NODE');
            return new SearchClient(
              new ElasticsearchSearchDriver({
                node,
                username:
                  config.get<string>('ELASTICSEARCH_USERNAME') || undefined,
                password: config.get<string>('ELASTICSEARCH_PASSWORD', ''),
                tls: mutualTlsFor(node, config.get<string>('MTLS_DIR')),
              }),
            );
          },
        }),
        disabled: adapter({ create: () => new DisabledSearchAdapter() }),
      },
      exports: [SearchHealthIndicator],
    }));
  }
}
