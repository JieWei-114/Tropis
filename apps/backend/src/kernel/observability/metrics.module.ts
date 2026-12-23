import { Module } from '@nestjs/common';
import { getHeapStatistics } from 'node:v8';
import {
  collectDefaultMetrics,
  Gauge,
  register,
  type Registry,
} from 'prom-client';

export const HEAP_LIMIT_METRIC = 'tropis_process_heap_limit_bytes';

/**
 * The V8 heap ceiling (--max-old-space-size, or V8's default for the
 * container's memory). prom-client's default metrics report the heap used
 * and the heap committed, and committed tracks used closely, so their ratio
 * says nothing about how near the process is to a heap OOM; used over this
 * limit does (alerts.yml HeapNearLimit).
 */
export function heapLimitGauge(registry: Registry = register): void {
  if (registry.getSingleMetric(HEAP_LIMIT_METRIC)) return;
  new Gauge({
    name: HEAP_LIMIT_METRIC,
    help: 'V8 heap size limit in bytes',
    registers: [registry],
    collect() {
      this.set(getHeapStatistics().heap_size_limit);
    },
  });
}

const DEFAULT_METRICS = Symbol('DEFAULT_METRICS');

/**
 * The process metrics registry (prom-client's default one), served by the
 * ops server on OPS_PORT, never on the public HTTP port. It holds the
 * process metrics; the HTTP and RPC RED metrics are recorded by the
 * transports (metrics.ts), and every other metric is declared by the module
 * that records it, as a provider of that module.
 *
 * Naming: tropis_<module>_<name>_<unit>, `_total` for counters, a base-unit
 * suffix otherwise; labels are bounded sets only (never a user, tenant,
 * email or raw path).
 */
@Module({
  providers: [
    {
      provide: DEFAULT_METRICS,
      useFactory: () => {
        if (!register.getSingleMetric('process_cpu_user_seconds_total')) {
          collectDefaultMetrics();
        }
        heapLimitGauge();
        return true;
      },
    },
  ],
})
export class MetricsModule {}
