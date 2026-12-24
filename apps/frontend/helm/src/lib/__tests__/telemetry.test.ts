import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsoleEvent, ErrorReport } from '../telemetry-otel';

const sent: ErrorReport[] = [];
const firsts: boolean[] = [];
const events: ConsoleEvent[] = [];
vi.mock('../env', () => ({ env: { VITE_OTLP_URL: 'http://otlp.test' } }));
vi.mock('../telemetry-otel', () => ({
  startOtel: () => ({
    error: (report: ErrorReport, first: boolean) => {
      sent.push(report);
      firsts.push(first);
    },
    event: (event: ConsoleEvent) => events.push(event),
  }),
}));

/** A page load: the module keeps what it reported for as long as it lives. */
async function load() {
  vi.resetModules();
  return import('../telemetry');
}

describe('telemetry', () => {
  beforeEach(() => {
    sent.length = firsts.length = events.length = 0;
    vi.stubGlobal('requestIdleCallback', (run: () => void) => run());
  });

  it('sends what broke before the SDK was there, and never the message', async () => {
    const { reportError, startTelemetry } = await load();
    const error = new TypeError('alice@example.com is not valid');
    reportError(error, 'boundary', { boundary: 'users' });
    expect(sent).toEqual([]);

    startTelemetry();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      type: 'TypeError',
      source: 'boundary',
      boundary: 'users',
    });
    expect(sent[0].stack).toContain('telemetry.test');
    expect(sent[0]).not.toHaveProperty('code');
    expect(JSON.stringify(sent[0])).not.toContain('alice@example.com');
  });

  it('hears errors and rejections nobody caught', async () => {
    const { startTelemetry } = await load();
    startTelemetry();
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('a') }));
    const rejection = Object.assign(new Event('unhandledrejection'), {
      reason: new RangeError('b'),
    });
    window.dispatchEvent(rejection);
    // A call the page gave up on is no failure.
    window.dispatchEvent(
      Object.assign(new Event('unhandledrejection'), {
        reason: new DOMException('gone', 'AbortError'),
      }),
    );
    await vi.waitFor(() =>
      expect(sent.map((r) => [r.source, r.type])).toEqual([
        ['uncaught', 'Error'],
        ['unhandled-rejection', 'RangeError'],
      ]),
    );
  });

  it('reports the same error once, and stops when a page keeps failing', async () => {
    const { MAX_REPORTS, reportCrash, reportError, startTelemetry } =
      await load();
    startTelemetry();
    const error = new Error('again');
    for (let i = 0; i < 5; i++) reportError(error, 'uncaught');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    for (let i = 0; i < 100; i++) {
      reportCrash({ type: 'panic', stack: `at ${i}`, at: 1 });
    }
    expect(sent).toHaveLength(MAX_REPORTS);
  });

  // The objective is a share of pages: one that fails ten times is one page.
  it('counts a page once, and once as failed', async () => {
    const { reportCrash, reportError, startTelemetry } = await load();
    startTelemetry();
    // The crash ended the run before this one.
    reportCrash({ type: 'panic', stack: 'at f', at: 1 });
    reportError(new Error('a'), 'uncaught');
    reportError(new TypeError('b'), 'uncaught');
    await vi.waitFor(() => expect(firsts).toEqual([false, true, false]));
    expect(events).toEqual([{ name: 'console.page' }]);
  });

  it('keeps the frames of a stack, without queries', async () => {
    const { stackFrames } = await load();
    const chrome =
      'Error: token=secret\n  second line\n    at f (https://x.test/a.js?t=secret:1:2)\n    at g (https://x.test/b.js:3:4)';
    expect(stackFrames(chrome)).toBe(
      'at f (https://x.test/a.js:1:2)\nat g (https://x.test/b.js:3:4)',
    );
    expect(
      stackFrames('f@https://x.test/a.js:1:2\n@https://x.test/b.js:3:4'),
    ).toBe('f@https://x.test/a.js:1:2\n@https://x.test/b.js:3:4');
    expect(stackFrames(undefined)).toBe('');
  });
});
