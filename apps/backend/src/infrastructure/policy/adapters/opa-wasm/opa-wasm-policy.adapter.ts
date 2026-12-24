import { loadPolicy, type LoadedPolicy } from '@open-policy-agent/opa-wasm';
import { AppError } from '../../../../kernel/errors';
import { createLogger } from '../../../../kernel/observability/logger';
import { probeCapability, type CapabilityHealth } from '../../../capability';
import type {
  PolicyDecision,
  PolicyInput,
  PolicyPort,
  PolicySubject,
} from '../../policy.port';
import { AUTHZ_WASM_BASE64 } from './authz.wasm';

/**
 * PolicyPort over the policy compiled to WebAssembly (policy/authz.rego,
 * `make policy`), evaluated in this process. No network call per decision, so
 * no timeout, circuit breaker or outage of a policy server to handle, and the
 * rules are always the ones this build was tested with.
 *
 * What a policy server would have added is kept another way: its decision
 * log is written by AuthorizationService.
 */
export class OpaWasmPolicyAdapter implements PolicyPort {
  private readonly logger = createLogger('policy');

  private constructor(private readonly policy: LoadedPolicy) {}

  /** Rejects when the module does not load, which stops the boot. */
  static async load(
    wasm: Uint8Array = Buffer.from(AUTHZ_WASM_BASE64, 'base64'),
  ): Promise<OpaWasmPolicyAdapter> {
    return new OpaWasmPolicyAdapter(await loadPolicy(wasm));
  }

  // Evaluation is synchronous and holds nothing between calls, so concurrent
  // requests cannot see each other's input.
  decide(input: PolicyInput): Promise<PolicyDecision> {
    return this.answer(() => this.evaluate(input));
  }

  permissions(subject: PolicySubject): Promise<string[]> {
    return this.answer(() => {
      const [answer] = this.policy.evaluate(
        { subject },
        'authz/permissions',
      ) as { result?: unknown }[];
      const granted = answer?.result;
      if (!Array.isArray(granted)) {
        throw new Error('The policy returned no permissions');
      }
      return (granted as string[]).sort();
    });
  }

  private answer<T>(ask: () => T): Promise<T> {
    try {
      return Promise.resolve(ask());
    } catch (err) {
      this.logger.error('evaluation-failed', 'The policy cannot answer', err);
      return Promise.reject(
        new AppError('SERVICE_UNAVAILABLE', {
          detail: 'Authorization cannot be decided right now',
          cause: err,
        }),
      );
    }
  }

  /** Evaluates a question every caller is refused: proves the module answers. */
  health(): Promise<CapabilityHealth> {
    return probeCapability('opa-wasm', () => {
      this.evaluate({
        subject: { id: '', tenant: '', roles: [] },
        action: '',
        resource: { type: '' },
      });
      return Promise.resolve();
    });
  }

  private evaluate(input: PolicyInput): PolicyDecision {
    const [answer] = this.policy.evaluate(input, 'authz/decision') as {
      result?: Partial<PolicyDecision>;
    }[];
    const { allow, reason } = answer?.result ?? {};
    if (typeof allow !== 'boolean' || typeof reason !== 'string') {
      throw new Error('The policy returned no decision');
    }
    return { allow, reason };
  }
}
