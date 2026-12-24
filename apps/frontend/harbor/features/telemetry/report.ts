import { stackFrames } from '@tropis/shared';
import { PAGES } from '@/lib/pages';

/**
 * What the site tells its operators about a page load: how fast it was (Core
 * Web Vitals) and what broke. Nothing about the visitor: no id, no message
 * (it can hold what somebody typed), no address other than the site's own
 * pages, and nothing stored in the browser.
 *
 * OTLP as JSON over `fetch`, by hand: a public page is judged by its weight,
 * and these few records need no OpenTelemetry SDK. The collector counts them
 * for the service levels (infra/otel/otel-collector.yaml, `count/browser`).
 */
type Attributes = Record<string, string | number | boolean>;
interface Entry {
  at: number;
  severity: 'info' | 'error';
  body: string;
  attributes: Attributes;
}

const SERVICE_NAME = 'tropis-harbor';
/** Past this many errors a page is stuck in a loop, and more say nothing. */
const MAX_ERRORS = 10;
/** How long records wait for others, so a page load is one or two requests. */
const FLUSH_MS = 5_000;

let entries: Entry[] = [];
let send: ((batch: Entry[]) => void) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const seen = new Set<string>();

/** One of the site's pages; any other address could say something of its own. */
function page(): string {
  const path = location.pathname.replace(/^\/(en|zh)(?=\/|$)/, '') || '/';
  return PAGES.some((known) => known.path === path) ? path : 'other';
}

function add(
  severity: Entry['severity'],
  body: string,
  attributes: Attributes,
): void {
  entries.push({
    at: Date.now(),
    severity,
    body,
    attributes: { ...attributes, 'url.path': page() },
  });
  timer ??= setTimeout(flush, FLUSH_MS);
}

function flush(): void {
  clearTimeout(timer);
  timer = undefined;
  if (!send || entries.length === 0) return;
  send(entries);
  entries = [];
}

function addError(error: unknown, source: string): void {
  // A call the page itself gave up on is no failure.
  if (error instanceof DOMException && error.name === 'AbortError') return;
  const type = error instanceof Error ? error.name : typeof error;
  const stack = stackFrames(error instanceof Error ? error.stack : undefined);
  const key = `${source} ${type} ${stack}`;
  if (seen.has(key) || seen.size >= MAX_ERRORS) return;
  seen.add(key);
  add('error', `${type} (${source})`, {
    'exception.type': type,
    'exception.stacktrace': stack,
    'error.source': source,
    // The objective counts pages with an error, not errors.
    ...(seen.size === 1 && { 'page.first_error': true }),
  });
}

/** From the moment this file is loaded, so an error while React starts counts. */
if (typeof window !== 'undefined') {
  window.addEventListener('error', (e) => {
    // Without an error object it is a resource that did not load, or a script
    // of another origin, about which the browser says nothing.
    if (e.error) addError(e.error, 'uncaught');
  });
  window.addEventListener('unhandledrejection', (e) =>
    addError(e.reason, 'unhandled-rejection'),
  );
}

const keyValues = (attributes: Attributes) =>
  Object.entries(attributes).map(([key, value]) => ({
    key,
    value:
      typeof value === 'string'
        ? { stringValue: value }
        : typeof value === 'number'
          ? { doubleValue: value }
          : { boolValue: value },
  }));

/** One OTLP/HTTP request for `batch`. */
const payload = (batch: Entry[], release: string) => ({
  resourceLogs: [
    {
      resource: {
        attributes: keyValues({
          'service.name': SERVICE_NAME,
          'service.version': release,
        }),
      },
      scopeLogs: [
        {
          scope: { name: SERVICE_NAME },
          logRecords: batch.map(({ at, severity, body, attributes }) => ({
            timeUnixNano: `${at}000000`,
            severityNumber: severity === 'error' ? 17 : 9,
            severityText: severity,
            body: { stringValue: body },
            attributes: keyValues(attributes),
          })),
        },
      ],
    },
  ],
});

/** Starts sending to the collector at `url`; once for a page load. */
export function startReporting(url: string, release: string): void {
  if (send) return;
  send = (batch) =>
    // `keepalive`: the request outlives the page it was made on.
    void fetch(`${url}/v1/logs`, {
      method: 'POST',
      keepalive: true,
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload(batch, release)),
    }).catch(() => undefined); // nobody to tell, and nothing the visitor lost

  add('info', 'site.page', { 'event.name': 'site.page' });
  // A chunk of its own, after the page: the browser keeps what it measured.
  import('web-vitals')
    .then(({ onCLS, onINP, onLCP }) => {
      for (const listen of [onCLS, onINP, onLCP]) {
        listen(({ name, value, rating }) =>
          add('info', 'site.web_vital', {
            'event.name': 'site.web_vital',
            metric: name,
            rating,
            value,
          }),
        );
      }
    })
    .catch((error: unknown) => console.warn('web vitals not loaded', error));
  // Most of them settle when the page is left. On `window`, which hears it
  // after the library, on `document`, did.
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
}
