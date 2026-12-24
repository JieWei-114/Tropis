import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { DisabledGraphAdapter } from './adapters/disabled/disabled-graph.adapter';
import { Neo4jGraphDriver } from './adapters/neo4j/neo4j-graph.driver';
import { GraphClient } from './graph.client';
import { GraphHealthIndicator } from './graph.health';
import { GRAPH, type GraphAdapterName, type GraphPort } from './graph.port';

/**
 * Provides GRAPH (GraphPort), adapter chosen by GRAPH_ADAPTER. Defaults to
 * `disabled` because the graph server is an optional compose profile.
 */
@Module({})
export class GraphModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (GraphModule.root ??= defineCapability<GraphPort, GraphAdapterName>({
      module: GraphModule,
      capability: 'graph',
      token: GRAPH,
      selector: 'GRAPH_ADAPTER',
      fallback: 'disabled',
      adapters: {
        neo4j: adapter({
          create: (config) =>
            new GraphClient(
              new Neo4jGraphDriver({
                uri: config.getOrThrow<string>('NEO4J_URI'),
                user: config.getOrThrow<string>('NEO4J_USER'),
                password: config.get<string>('NEO4J_PASSWORD', ''),
              }),
            ),
        }),
        disabled: adapter({ create: () => new DisabledGraphAdapter() }),
      },
      exports: [GraphHealthIndicator],
    }));
  }
}
