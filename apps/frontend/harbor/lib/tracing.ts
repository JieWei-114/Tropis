import 'server-only';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  NodeTracerProvider,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace-node';
import { release } from './site';

/**
 * Next writes the whole address a visitor opened into its spans, and a query
 * can say anything about them (`?email=…`). The page is all we want to know.
 */
const withoutQueries: SpanProcessor = {
  onStart: () => undefined,
  onEnding(span) {
    span.updateName(withoutQuery(span.name));
    for (const key of ['http.target', 'next.span_name']) {
      const value = span.attributes[key];
      if (typeof value === 'string')
        span.setAttribute(key, withoutQuery(value));
    }
  },
  onEnd: () => undefined,
  forceFlush: async () => undefined,
  shutdown: async () => undefined,
};
const withoutQuery = (address: string) => address.replace(/\?.*$/s, '');

/**
 * Sends the spans Next makes (a request, its render, each fetch) to the
 * collector, for as long as the server runs. The exporter and the sampler read
 * the standard variables: OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_TRACES_SAMPLER.
 *
 * Nothing is flushed at the end: a pod gets no visitors in its last ten
 * seconds (preStop), and spans wait five.
 */
export function startTracing(): void {
  new NodeTracerProvider({
    resource: resourceFromAttributes({
      'service.name': 'tropis-harbor',
      'service.version': release(),
    }),
    spanProcessors: [
      withoutQueries,
      new BatchSpanProcessor(new OTLPTraceExporter()),
    ],
  }).register();
}
