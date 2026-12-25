import { context, propagation } from '@opentelemetry/api';

/**
 * The `traceparent` of the request being answered, for a call to the backend:
 * its spans then belong to the same trace. Empty where tracing is off.
 */
export function traceHeaders(): { traceparent?: string } {
  const headers: { traceparent?: string } = {};
  propagation.inject(context.active(), headers);
  return headers;
}
