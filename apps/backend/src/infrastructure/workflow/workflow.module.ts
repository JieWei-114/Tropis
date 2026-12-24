import { DynamicModule, Module } from '@nestjs/common';
import { adapter, defineCapability } from '../capability';
import { DisabledWorkflowAdapter } from './adapters/disabled/disabled-workflow.adapter';
import type { TemporalClientHolder } from './adapters/temporal/temporal-client.holder';
import { TemporalWorkflowAdapter } from './adapters/temporal/temporal-workflow.adapter';
import { TemporalWorkflowModule } from './adapters/temporal/temporal-workflow.module';
import { TEMPORAL_CLIENT } from './adapters/temporal/temporal.constants';
import { WorkflowHealthIndicator } from './workflow.health';
import {
  WORKFLOW,
  type WorkflowAdapterName,
  type WorkflowPort,
} from './workflow.port';
import {
  WORKFLOW_QUEUES,
  WorkflowRegistry,
  type WorkflowQueueDefinition,
} from './workflow.registry';

@Module({})
class WorkflowFeatureModule {}

/**
 * Provides WORKFLOW (WorkflowPort), adapter chosen by WORKFLOW_ADAPTER.
 * `temporal` (default) degrades to unavailable while the server is down and
 * reconnects when it is back.
 *
 * A module that starts workflows imports forFeature({ queue, workflowTypes })
 * to declare which queue each type runs on; the worker side of that queue is
 * WorkflowWorkerModule.forFeature, in the module's worker module.
 */
@Module({})
export class WorkflowModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (WorkflowModule.root ??= defineCapability<
      WorkflowPort,
      WorkflowAdapterName
    >({
      module: WorkflowModule,
      capability: 'workflow',
      token: WORKFLOW,
      selector: 'WORKFLOW_ADAPTER',
      fallback: 'temporal',
      adapters: {
        temporal: adapter({
          connection: TemporalWorkflowModule,
          inject: [TEMPORAL_CLIENT, WORKFLOW_QUEUES],
          create: (
            _config,
            clients: TemporalClientHolder,
            registry: WorkflowRegistry,
          ) => new TemporalWorkflowAdapter(clients, registry),
        }),
        disabled: adapter({ create: () => new DisabledWorkflowAdapter() }),
      },
      exports: [
        { provide: WORKFLOW_QUEUES, useFactory: () => new WorkflowRegistry() },
        WorkflowHealthIndicator,
      ],
    }));
  }

  static forFeature(definition: WorkflowQueueDefinition): DynamicModule {
    const root = WorkflowModule.forRoot();
    return {
      module: WorkflowFeatureModule,
      imports: [root],
      providers: [
        {
          provide: Symbol(`WORKFLOW_QUEUES:${definition.queue}`),
          inject: [WORKFLOW_QUEUES],
          useFactory: (registry: WorkflowRegistry) => {
            registry.register(definition);
            return true;
          },
        },
      ],
      exports: [root],
    };
  }
}
