/**
 * The OpenTelemetry half of telemetry.ts: exporters, the sampler and the
 * traced fetch. Loaded on its own after the first render.
 */
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchLogRecordProcessor,
  LoggerProvider,
} from '@opentelemetry/sdk-logs';
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  TraceIdRatioBasedSampler,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { env } from './env';

/** Where an error surfaced. */
export type ErrorSource =
  | 'boundary'
  | 'uncaught'
  | 'unhandled-rejection'
  | 'native'
  | 'background'; // work nobody waits for, so nothing on the screen says it

export interface ErrorReport {
  source: ErrorSource;
  type: string;
  /** Frames only, never the message, which can hold user data. */
  stack: string;
  route: string;
  at: number;
  /** The catalog code and trace of a failed API call. */
  code?: string;
  traceId?: string;
  boundary?: string;
}

/**
 * What the console's service levels are made of. The collector turns these
 * into counters (`count` in infra/otel/otel-collector.yaml) and lets only the
 * values listed there through: a browser is anyone, and every new value would
 * be a new series in Prometheus. The logs keep the numbers and the page.
 */
export type ConsoleEvent =
  | { name: 'console.page' }
  | {
      name: 'console.web_vital';
      metric: string;
      /** The library's verdict: its `good` is Google's limit for the metric. */
      rating: string;
      value: number;
    }
  /** Once a minute while someone looks at the page. */
  | { name: 'console.live'; open: boolean };

export interface Otel {
  error(report: ErrorReport, first: boolean): void;
  event(event: ConsoleEvent): void;
}

export const SERVICE_NAME = 'tropis-helm';

/**
 * Calls that get no span: streams, which last as long as the page, and the
 * tracker's own delivery.
 */
const UNTRACED = [
  '/api/realtime/',
  '/api/v1/track',
  '.UserAdminService/WatchOnboarding',
];

/** What is said about every span and log of this page. */
const resource = resourceFromAttributes({
  'service.name': SERVICE_NAME,
  'service.version': env.VITE_RELEASE,
  'user_agent.original': navigator.userAgent,
  // One page load, kept in memory only: it ties a page's errors and calls
  // together without following anyone from one visit to the next.
  'session.id': crypto.randomUUID(),
});

/** `/api/users/6650…/avatar` → `/api/users/:id/avatar`: a name, not a record. */
export const routeOf = (path: string): string =>
  path.replace(/\/(?:[0-9a-f]{24}|[0-9a-f-]{36}|\d+)(?=\/|$)/gi, '/:id');

/**
 * `fetch` with a client span around each call to the API. It replaces the
 * `traceparent` the SDK put on the request with the span's own, which makes
 * the backend's spans its children. Not the exporter's own calls to
 * `endpoint`, which may be on the API's origin: each would make a span, and
 * that span the next call, for as long as the page is open.
 */
export function traceFetch(
  original: typeof fetch,
  apiOrigins: ReadonlySet<string>,
  provider: BasicTracerProvider,
  endpoint: string,
): typeof fetch {
  const tracer = provider.getTracer(SERVICE_NAME);
  const own = `${new URL(endpoint, window.location.href).href.replace(/\/$/, '')}/`;
  return async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(
      input instanceof Request ? input.url : input,
      window.location.href,
    );
    if (
      !apiOrigins.has(url.origin) ||
      url.href.startsWith(own) ||
      UNTRACED.some((path) => url.pathname.includes(path))
    ) {
      return original(input, init);
    }
    const method = init?.method ?? request?.method ?? 'GET';
    const route = routeOf(url.pathname);
    const span = tracer.startSpan(`${method} ${route}`, {
      kind: SpanKind.CLIENT,
      attributes: {
        'http.request.method': method,
        'url.template': route,
        'server.address': url.host,
      },
    });
    const { traceId, spanId, traceFlags } = span.spanContext();
    const headers = new Headers(init?.headers ?? request?.headers);
    headers.set(
      'traceparent',
      `00-${traceId}-${spanId}-${traceFlags.toString(16).padStart(2, '0')}`,
    );
    try {
      const res = await original(input, { ...init, headers });
      span.setAttribute('http.response.status_code', res.status);
      if (res.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      return res;
    } catch (err) {
      const type = (err as { name?: string } | null)?.name ?? 'unknown';
      span.setAttribute('error.type', type);
      // A call the page gave up on did not fail.
      if (type !== 'AbortError') {
        span.setStatus({ code: SpanStatusCode.ERROR });
      }
      throw err;
    } finally {
      span.end();
    }
  };
}

/**
 * The sampler decides by trace id alone, as the backend's does: with the same
 * ratio on both sides a trace is kept whole or not at all.
 */
export const tracerProvider = (
  ratio: number,
  processor: SpanProcessor,
): BasicTracerProvider =>
  new BasicTracerProvider({
    resource,
    sampler: new TraceIdRatioBasedSampler(ratio),
    spanProcessors: [processor],
  });

/** Starts exporting to `endpoint`; returns what sends one error or event. */
export function startOtel(endpoint: string): Otel {
  const base = endpoint.replace(/\/+$/, '');
  // The batch processors flush when the page is hidden, so the last spans of
  // a visit are not lost.
  window.fetch = traceFetch(
    window.fetch.bind(window),
    new Set(
      [env.VITE_API_BASE_URL, env.VITE_RPC_URL, env.VITE_ADMIN_RPC_URL].map(
        (url) => new URL(url, window.location.href).origin,
      ),
    ),
    tracerProvider(
      env.VITE_TRACES_SAMPLE_RATIO,
      new BatchSpanProcessor(
        new OTLPTraceExporter({ url: `${base}/v1/traces` }),
      ),
    ),
    base,
  );

  const logger = new LoggerProvider({
    resource,
    processors: [
      new BatchLogRecordProcessor({
        exporter: new OTLPLogExporter({ url: `${base}/v1/logs` }),
      }),
    ],
  }).getLogger(SERVICE_NAME);
  const error: Otel['error'] = (report, first) =>
    logger.emit({
      eventName: 'exception',
      severityNumber: SeverityNumber.ERROR,
      severityText: 'error',
      timestamp: report.at,
      body: `${report.type} (${report.source})`,
      attributes: {
        'exception.type': report.type,
        'exception.stacktrace': report.stack,
        'error.source': report.source,
        ...(first && { 'page.first_error': true }),
        'url.path': routeOf(report.route),
        ...(report.boundary && { 'ui.boundary': report.boundary }),
        ...(report.code && { 'error.code': report.code }),
        // The failed call's trace: Grafana links it to Tempo.
        ...(report.traceId && { trace_id: report.traceId }),
      },
    });
  const event: Otel['event'] = ({ name, ...attributes }) =>
    logger.emit({
      eventName: name,
      severityNumber: SeverityNumber.INFO,
      severityText: 'info',
      body: name,
      attributes: {
        // Also as an attribute: Loki does not keep eventName.
        'event.name': name,
        'url.path': routeOf(window.location.pathname),
        ...attributes,
      },
    });
  return { error, event };
}
