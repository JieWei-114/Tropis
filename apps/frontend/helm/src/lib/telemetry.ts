/**
 * Telemetry of the console: errors nobody caught and the ones a boundary
 * did, a span per API call that the backend's trace continues, so a slow
 * or failed click can be followed from the browser to the database, and what
 * the console's service levels count (infra/prometheus/slo.yml).
 *
 * Sent over OTLP to the collector's browser endpoint (VITE_OTLP_URL); off
 * when that is not set. Behaviour analytics is a different thing with its own
 * path (tracking.ts): that says what users do, this says what broke.
 *
 * This file is loaded with the app and only listens and queues. The
 * OpenTelemetry SDK (telemetry-otel.ts) comes after the first render, in a
 * chunk of its own, so it never delays the page.
 */
import { parseApiError } from '@tropis/sdk';
import { env } from './env';
import type {
  ConsoleEvent,
  ErrorReport,
  ErrorSource,
  Otel,
} from './telemetry-otel';

/** Past this many reports a page is stuck in a loop, and more say nothing. */
export const MAX_REPORTS = 30;

const queue: ((otel: Otel) => void)[] = [];
const seen = new Set<string>();
let failed = false;
/** Now, or as soon as the SDK is there. */
let deliver = (send: (otel: Otel) => void): void => void queue.push(send);

/** `at f (https://host/x.js?v=1:1:2)` and `f@https://host/x.js:1:2`. */
const FRAME = /^\s*at .+$|^.*@.+:\d+:\d+$/;

/**
 * The frames of a stack. Its first line repeats the message, and URLs may
 * carry a query, so neither is kept.
 */
export function stackFrames(stack: string | undefined): string {
  return (stack ?? '')
    .split('\n')
    .filter((line) => FRAME.test(line))
    .slice(0, 50)
    .map((line) => line.trim().replace(/[?#][^:)\s]*/g, ''))
    .join('\n');
}

/** Queues or sends one error, each distinct one once per page load. */
export function reportError(
  error: unknown,
  source: ErrorSource,
  extra: { boundary?: string } = {},
): void {
  if (!env.VITE_OTLP_URL) return;
  // A call the page itself gave up on is no failure.
  if (error instanceof DOMException && error.name === 'AbortError') return;
  const api = parseApiError(error);
  // Anything that is no API answer parses as a bare INTERNAL: no code to send.
  const known = api.code !== 'INTERNAL' || api.traceId;
  send({
    source,
    type: error instanceof Error ? error.name : typeof error,
    stack: stackFrames(error instanceof Error ? error.stack : undefined),
    route: window.location.pathname,
    at: Date.now(),
    ...(known && { code: api.code, traceId: api.traceId }),
    ...extra,
  });
}

/** What the native shell kept of a crash that ended its last run. */
export interface CrashReport {
  type: string;
  stack: string;
  at: number;
}

export function reportCrash(crash: CrashReport): void {
  if (!env.VITE_OTLP_URL) return;
  send({ ...crash, source: 'native', route: '' });
}

function send(report: ErrorReport): void {
  const key = `${report.source} ${report.type} ${report.code} ${report.stack}`;
  if (seen.has(key) || seen.size >= MAX_REPORTS) return;
  // The page's first: the objective counts pages with an error, not errors.
  // A crash the shell kept belongs to the run before.
  const first = report.source !== 'native' && !failed;
  if (first) failed = true;
  seen.add(key);
  deliver((otel) => otel.error(report, first));
}

/** One of the things the console's service levels count. */
export function recordEvent(event: ConsoleEvent): void {
  if (env.VITE_OTLP_URL) deliver((otel) => otel.event(event));
}

/**
 * Listens for errors from now on, and loads the SDK once the browser is idle.
 * Failing to load it costs the telemetry, never the page.
 */
export function startTelemetry(): void {
  const endpoint = env.VITE_OTLP_URL;
  if (!endpoint) return;
  window.addEventListener('error', (e) => {
    // Without an error object it is a resource that did not load, or a
    // script of another origin, about which the browser says nothing.
    if (e.error) reportError(e.error, 'uncaught');
  });
  window.addEventListener('unhandledrejection', (e) =>
    reportError(e.reason, 'unhandled-rejection'),
  );
  recordEvent({ name: 'console.page' });
  const load = () =>
    void import('./telemetry-otel')
      .then(({ startOtel }) => {
        const otel = startOtel(endpoint);
        deliver = (send) => send(otel);
        queue.splice(0).forEach(deliver);
      })
      .catch((err: unknown) => console.warn('[telemetry] not loaded', err));
  // Safari has no requestIdleCallback.
  if ('requestIdleCallback' in window) requestIdleCallback(load);
  else setTimeout(load, 1_000);
}
