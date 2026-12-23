import { DynamicModule, Module } from '@nestjs/common';
import { OpaWasmPolicyAdapter } from './adapters/opa-wasm/opa-wasm-policy.adapter';
import { PolicyHealthIndicator } from './policy.health';
import { POLICY, type PolicyPort } from './policy.port';

/**
 * Provides POLICY (PolicyPort): the compiled OPA policy, in process. There is
 * deliberately no `disabled` adapter: switching authorization off is not a
 * configuration choice.
 */
@Module({})
export class PolicyModule {
  private static root?: DynamicModule;

  static forRoot(): DynamicModule {
    return (PolicyModule.root ??= {
      module: PolicyModule,
      providers: [
        {
          provide: POLICY,
          useFactory: (): Promise<PolicyPort> => OpaWasmPolicyAdapter.load(),
        },
        PolicyHealthIndicator,
      ],
      exports: [POLICY, PolicyHealthIndicator],
    });
  }
}
