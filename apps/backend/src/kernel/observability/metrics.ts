import {
  Counter,
  Gauge,
  Histogram,
  register,
  type Registry,
} from 'prom-client';

/**
 * RED metrics for every HTTP route and RPC method, recorded automatically by
 * HttpMetricsMiddleware and the RPC metrics interceptor.
 *
 * Naming: `tropis_<module>_<name>_<unit>`, with `_total` for counters and a
 * base unit suffix (`_seconds`, `_bytes`) otherwise. Labels are bounded
 * sets only: a route template, never a raw path; a status class, never a
 * user or email. The one exception is usage per tenant and API key, whose
 * labels are capped (usage-metrics.ts).
 *
 * Instruments live on prom-client's default registry, which the ops server
 * serves at :OPS_PORT/metrics (foundation/health/ops-server.ts).
 */
export const HTTP_REQUESTS_METRIC = 'tropis_http_server_requests_total';
export const HTTP_DURATION_METRIC = 'tropis_http_server_duration_seconds';
export const RPC_REQUESTS_METRIC = 'tropis_rpc_server_requests_total';
export const RPC_DURATION_METRIC = 'tropis_rpc_server_duration_seconds';
export const ERRORS_METRIC = 'tropis_errors_total';
export const RPC_IN_FLIGHT_METRIC = 'tropis_rpc_server_in_flight';
export const RPC_OPEN_STREAMS_METRIC = 'tropis_rpc_server_open_streams';

const DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];

type HttpLabel = 'method' | 'route' | 'status_class';
type RpcLabel = 'service' | 'method' | 'code';

/** The counter `name` on `registry`, created on first use. */
export function counter<L extends string>(
  name: string,
  help: string,
  labelNames: readonly L[],
  registry: Registry = register,
): Counter<L> {
  return (
    (registry.getSingleMetric(name) as Counter<L> | undefined) ??
    new Counter<L>({ name, help, labelNames, registers: [registry] })
  );
}

/** The histogram `name` on `registry`, created on first use. */
export function histogram<L extends string>(
  name: string,
  help: string,
  labelNames: readonly L[],
  registry: Registry = register,
  buckets: readonly number[] = DURATION_BUCKETS,
): Histogram<L> {
  return (
    (registry.getSingleMetric(name) as Histogram<L> | undefined) ??
    new Histogram<L>({
      name,
      help,
      labelNames,
      buckets: [...buckets],
      registers: [registry],
    })
  );
}

/** The gauge `name` on `registry`, created on first use. */
export function gauge<L extends string>(
  name: string,
  help: string,
  labelNames: readonly L[],
  registry: Registry = register,
): Gauge<L> {
  return (
    (registry.getSingleMetric(name) as Gauge<L> | undefined) ??
    new Gauge<L>({ name, help, labelNames, registers: [registry] })
  );
}

export interface RedMetrics {
  httpRequests: Counter<HttpLabel>;
  httpDuration: Histogram<HttpLabel>;
  rpcRequests: Counter<RpcLabel>;
  rpcDuration: Histogram<RpcLabel>;
}

/** The RED instruments on `registry`, created on first use. */
export function redMetrics(registry: Registry = register): RedMetrics {
  return {
    httpRequests: counter(
      HTTP_REQUESTS_METRIC,
      'HTTP requests served, by route template and status class',
      ['method', 'route', 'status_class'],
      registry,
    ),
    httpDuration: histogram(
      HTTP_DURATION_METRIC,
      'HTTP request duration in seconds, by route template and status class',
      ['method', 'route', 'status_class'],
      registry,
    ),
    rpcRequests: counter(
      RPC_REQUESTS_METRIC,
      'RPC calls served, by service, method and Connect code',
      ['service', 'method', 'code'],
      registry,
    ),
    rpcDuration: histogram(
      RPC_DURATION_METRIC,
      'RPC call duration in seconds, by service, method and Connect code',
      ['service', 'method', 'code'],
      registry,
    ),
  };
}

/**
 * Unary RPCs being handled now, by listener tier (`public` | `internal`).
 * Admission control sheds calls with UNAVAILABLE once it reaches
 * RPC_MAX_IN_FLIGHT (rpc/interceptors/admission.interceptor.ts).
 */
export function rpcInFlightGauge(registry: Registry = register): Gauge<'tier'> {
  return (
    (registry.getSingleMetric(RPC_IN_FLIGHT_METRIC) as
      | Gauge<'tier'>
      | undefined) ??
    new Gauge<'tier'>({
      name: RPC_IN_FLIGHT_METRIC,
      help: 'Unary RPCs in flight, by listener tier',
      labelNames: ['tier'],
      registers: [registry],
    })
  );
}

/**
 * RPC streams open now (health Watch, reflection), by listener tier.
 * Admission control refuses new ones at RPC_MAX_STREAMS per listener and
 * RPC_MAX_STREAMS_PER_ADDRESS per client (rpc/interceptors/admission.interceptor.ts).
 */
export function rpcOpenStreamsGauge(
  registry: Registry = register,
): Gauge<'tier'> {
  return (
    (registry.getSingleMetric(RPC_OPEN_STREAMS_METRIC) as
      | Gauge<'tier'>
      | undefined) ??
    new Gauge<'tier'>({
      name: RPC_OPEN_STREAMS_METRIC,
      help: 'RPC streams open, by listener tier',
      labelNames: ['tier'],
      registers: [registry],
    })
  );
}

/**
 * Error responses by catalog code (packages/contracts-errors/src/catalog.json, a
 * bounded set) and transport (`http` | `rpc`). The status class and Connect
 * code cannot tell a wrong password from a rate limit or a bad request; the
 * auth-failure and rate-limit alerts (infra/prometheus/alerts.yml) read this.
 */
export function errorsCounter(
  registry: Registry = register,
): Counter<'transport' | 'code'> {
  return counter(
    ERRORS_METRIC,
    'Error responses, by transport and error catalog code',
    ['transport', 'code'],
    registry,
  );
}

export function statusClass(status: number): string {
  if (status >= 100 && status < 600) return `${Math.floor(status / 100)}xx`;
  return 'unknown';
}

/** Methods outside this set are reported as `OTHER` (bounded label). */
const HTTP_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

export function methodLabel(method: string | undefined): string {
  const m = (method ?? '').toUpperCase();
  return HTTP_METHODS.has(m) ? m : 'OTHER';
}
