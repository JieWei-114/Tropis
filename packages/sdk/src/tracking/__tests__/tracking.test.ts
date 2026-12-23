import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTracker, type TrackedEvent } from '../index';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

describe('tracker.reset', () => {
  const sent: TrackedEvent[][] = [];

  beforeEach(() => {
    sent.length = 0;
    const win = Object.assign(new EventTarget(), {
      localStorage: memoryStorage(),
      sessionStorage: memoryStorage(),
      location: { pathname: '/users' },
      setInterval: () => 0,
      clearInterval: () => undefined,
    });
    vi.stubGlobal('window', win);
    vi.stubGlobal(
      'document',
      Object.assign(new EventTarget(), {
        visibilityState: 'visible',
        referrer: '',
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: { body: string }) => {
        sent.push((JSON.parse(init.body) as { events: TrackedEvent[] }).events);
        return Promise.resolve(new Response(null, { status: 202 }));
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  // Reproduces the gap: after a sign-out the events kept the previous
  // user's id, and the anonymous id tied the next person to them.
  it('sends the previous user’s events, then starts a new anonymous identity', () => {
    const tracker = createTracker({ endpoint: 'http://api/track' });
    tracker.identify('user-1');
    tracker.track('nav.click');

    tracker.reset();
    tracker.track('page.view');
    tracker.flush();

    const [before, after] = sent;
    expect(before).toHaveLength(1);
    expect(before[0].userId).toBe('user-1');
    expect(after[0].userId).toBeUndefined();
    expect(after[0].anonymousId).not.toBe(before[0].anonymousId);
  });

  it('keeps the anonymous id across trackers until a reset', () => {
    const first = createTracker({ endpoint: 'http://api/track' });
    first.track('nav.click');
    first.flush();
    const second = createTracker({ endpoint: 'http://api/track' });
    second.track('nav.click');
    second.flush();
    expect(sent[1][0].anonymousId).toBe(sent[0][0].anonymousId);
  });
});

describe('tracker delivery', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let win: EventTarget;

  beforeEach(() => {
    vi.useFakeTimers();
    win = Object.assign(new EventTarget(), {
      localStorage: memoryStorage(),
      sessionStorage: memoryStorage(),
      location: { pathname: '/' },
      setInterval: () => 0,
      clearInterval: () => undefined,
    });
    vi.stubGlobal('window', win);
    vi.stubGlobal(
      'document',
      Object.assign(new EventTarget(), {
        visibilityState: 'visible',
        referrer: '',
      }),
    );
    fetchMock = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 202 })),
    );
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('sends a batch once it reaches the batch size', () => {
    const tracker = createTracker({
      endpoint: 'http://api/track',
      maxBatch: 3,
    });
    tracker.track('a');
    tracker.track('b');
    expect(fetchMock).not.toHaveBeenCalled();
    tracker.track('c');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // A page on plain HTTP: crypto without randomUUID.
  it('makes v4 event ids without crypto.randomUUID', () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', {
      getRandomValues: (a: Uint8Array<ArrayBuffer>) => real.getRandomValues(a),
    });
    const tracker = createTracker({
      endpoint: 'http://api/track',
      maxBatch: 2,
    });
    tracker.track('a');
    tracker.track('b');
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const { events } = JSON.parse(init.body) as { events: TrackedEvent[] };
    const v4 =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    for (const event of events) expect(event.eventId).toMatch(v4);
    expect(events[0].eventId).not.toBe(events[1].eventId);
  });

  it('hands the buffer to sendBeacon when the page is hidden away', () => {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal('navigator', { sendBeacon });
    const tracker = createTracker({ endpoint: 'http://api/track' });
    tracker.track('a');
    win.dispatchEvent(new Event('pagehide'));
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Reproduces the gap: a batch that failed was dropped, although the server
  // drops a repeated eventId, so a second send is harmless.
  it('sends a failed batch once more, and only once', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
    const tracker = createTracker({ endpoint: 'http://api/track' });
    tracker.track('a');
    tracker.flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const ids = fetchMock.mock.calls.map(
      ([, init]) =>
        (
          JSON.parse((init as { body: string }).body) as {
            events: TrackedEvent[];
          }
        ).events[0].eventId,
    );
    expect(ids[1]).toBe(ids[0]); // same events, so the server drops the repeat
  });

  it('does not retry a batch the server refused as invalid', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 400 }));
    const tracker = createTracker({ endpoint: 'http://api/track' });
    tracker.track('a');
    tracker.flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
