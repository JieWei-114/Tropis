import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { routeOf, traceFetch, tracerProvider } from '../telemetry-otel';

const API = 'https://api.test';

function setup(answer: () => Promise<Response>, ratio = 1) {
  const exporter = new InMemorySpanExporter();
  const original = vi.fn(answer) as Mock<typeof fetch>;
  const traced = traceFetch(
    original,
    new Set([API]),
    tracerProvider(ratio, new SimpleSpanProcessor(exporter)),
    `${API}/otlp`,
  );
  const sentHeader = () =>
    new Headers(original.mock.calls[0]?.[1]?.headers).get('traceparent');
  return { exporter, original, traced, sentHeader };
}
const ok = () => Promise.resolve(new Response('{}', { status: 200 }));

describe('traceFetch', () => {
  it('makes the call the parent of what the backend does for it', async () => {
    const { exporter, traced, sentHeader } = setup(ok);
    // The SDK puts a trace of its own on every request.
    await traced(`${API}/api/users/6650a1f2c3d4e5f601234567/avatar?x=1`, {
      method: 'POST',
      headers: { traceparent: `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01` },
    });
    const [span] = exporter.getFinishedSpans();
    const { traceId, spanId } = span.spanContext();
    expect(sentHeader()).toBe(`00-${traceId}-${spanId}-01`);
    expect(span.name).toBe('POST /api/users/:id/avatar');
    expect(span.attributes['http.response.status_code']).toBe(200);
    // Neither the record's id nor the query is recorded.
    expect(JSON.stringify(span.attributes)).not.toMatch(/6650a1f2|x=1/);
  });

  it('marks a failed call, not one the page gave up on', async () => {
    const statusOf = async (error: Error) => {
      const { exporter, traced } = setup(() => Promise.reject(error));
      await expect(traced(`${API}/x`)).rejects.toBe(error);
      return exporter.getFinishedSpans()[0].status.code;
    };
    expect(await statusOf(new TypeError('Failed to fetch'))).toBe(2);
    expect(await statusOf(new DOMException('', 'AbortError') as Error)).toBe(0);
  });

  // Reproduces the gap: with the collector behind the API's origin, every
  // export was traced and exported in turn, every 5 s in every open tab.
  it('does not trace the export of traces', async () => {
    const { exporter, traced } = setup(ok);
    await traced(`${API}/otlp/v1/traces`, { method: 'POST' });
    expect(exporter.getFinishedSpans()).toEqual([]);
    await traced(`${API}/otlp-status`);
    expect(exporter.getFinishedSpans()).toHaveLength(1);
  });

  it('leaves other hosts, streams and the tracker alone', async () => {
    const { exporter, original, traced } = setup(ok);
    const init = { headers: { a: '1' } };
    const untouched = [
      'https://elsewhere.test/x',
      `${API}/api/realtime/events`,
      `${API}/api/v1/track`,
      `${API}/tropis.user.admin.v1.UserAdminService/WatchOnboarding`,
    ];
    for (const url of untouched) await traced(url, init);
    expect(original.mock.calls).toEqual(untouched.map((url) => [url, init]));
    expect(exporter.getFinishedSpans()).toEqual([]);
  });

  it('still passes the trace on when it is not kept', async () => {
    const { exporter, traced, sentHeader } = setup(ok, 0);
    await traced(`${API}/x`);
    expect(sentHeader()).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/);
    expect(exporter.getFinishedSpans()).toEqual([]);
  });
});

it('routeOf names a route, not a record', () => {
  expect(routeOf('/api/x/42/y')).toBe('/api/x/:id/y');
  expect(routeOf('/tropis.user.v1.UserService/GetUser')).toBe(
    '/tropis.user.v1.UserService/GetUser',
  );
});
