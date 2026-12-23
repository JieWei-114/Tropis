import { counter, histogram } from '../../kernel/observability/metrics';
import { isInfraFailure } from './failure-class';

export const CAPABILITY_CALLS_METRIC = 'tropis_capability_calls_total';
export const CAPABILITY_DURATION_METRIC = 'tropis_capability_duration_seconds';

/**
 * `unavailable`: the backing system could not be reached (failure-class.ts),
 * so its health is the thing to look at. `error`: it answered, or the port
 * refused the call, so the call itself is.
 */
export type CapabilityOutcome = 'ok' | 'error' | 'unavailable';

/** Not work the caller asked for: probes and lifecycle hooks. */
const UNMEASURED = new Set(['health', 'close', 'constructor']);
const LIFECYCLE_HOOK = /^on[A-Z]/;

const calls = () =>
  counter(
    CAPABILITY_CALLS_METRIC,
    'Calls to a capability port, by operation, adapter and outcome',
    ['capability', 'operation', 'adapter', 'outcome'] as const,
  );
const duration = () =>
  histogram(
    CAPABILITY_DURATION_METRIC,
    'Duration of a capability port call in seconds',
    ['capability', 'operation', 'adapter'] as const,
  );

/**
 * `port` with rate, errors and duration recorded for every call that returns
 * a promise. The capability modules wrap what they provide, so an adapter
 * needs no metrics of its own and swapping one keeps the series comparable
 * (`adapter` is a label). Labels are the port's method names and the adapter
 * selectors: bounded, never a key, table or tenant.
 */
export function measured<T extends object>(
  capability: string,
  adapter: string,
  port: T,
): T {
  const wrappers = new Map<string, unknown>();
  return new Proxy(port, {
    get(target, name): unknown {
      const member: unknown = Reflect.get(target, name, target);
      if (
        typeof name !== 'string' ||
        typeof member !== 'function' ||
        UNMEASURED.has(name) ||
        LIFECYCLE_HOOK.test(name)
      ) {
        return typeof member === 'function' && name !== 'constructor'
          ? (member.bind(target) as unknown)
          : member;
      }
      let wrapper = wrappers.get(name);
      if (!wrapper) {
        wrapper = measure(capability, name, adapter, (args) =>
          Reflect.apply(member, target, args),
        );
        wrappers.set(name, wrapper);
      }
      return wrapper;
    },
  });
}

function measure(
  capability: string,
  operation: string,
  adapter: string,
  call: (args: unknown[]) => unknown,
): (...args: unknown[]) => unknown {
  const labels = { capability, operation, adapter };
  return (...args) => {
    const started = process.hrtime.bigint();
    const record = (outcome: CapabilityOutcome) => {
      calls().inc({ ...labels, outcome });
      duration().observe(
        labels,
        Number(process.hrtime.bigint() - started) / 1e9,
      );
    };
    const result = call(args);
    // A getter-like method (isAvailable, subscribe) does no work to time.
    if (!(result instanceof Promise)) return result;
    // Observed on the side: the caller gets the port's own promise.
    result.then(
      () => record('ok'),
      (err: unknown) => record(isInfraFailure(err) ? 'unavailable' : 'error'),
    );
    return result;
  };
}
