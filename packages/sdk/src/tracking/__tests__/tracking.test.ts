import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createTracker as create,
  createTrackingConsent,
  type TrackedEvent,
  type TrackerOptions,
} from '../index';

/** A tracker of someone who agreed; the gate has its own tests below. */
const createTracker = (options: Omit<TrackerOptions, 'consent'>) =>
  create({
    ...options,
    consent: createTrackingConsent({ untilChosen: 'granted' }),
  });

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

describe('tracking consent', () => {
  let local: Storage;
  let session: Storage;
  let sent: TrackedEvent[][];
  let win: EventTarget;

  function browser(signals: object = {}) {
    local = memoryStorage();
    session = memoryStorage();
    sent = [];
    win = Object.assign(new EventTarget(), {
      localStorage: local,
      sessionStorage: session,
      location: { pathname: '/' },
      setInterval: () => 0,
      clearInterval: () => undefined,
    });
    vi.stubGlobal('window', win);
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('navigator', { userAgent: 'test', ...signals });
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
  }
  const start = (
    consent = createTrackingConsent(),
    options: Partial<TrackerOptions> = {},
  ) => ({
    consent,
    tracker: create({ endpoint: 'http://api/track', consent, ...options }),
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // Reproduces the gap: loading the page wrote a permanent id and sent
  // events before anyone was asked.
  it('stores and sends nothing until they agree, then only what follows', () => {
    browser();
    const { tracker, consent } = start();
    tracker.track('before');
    tracker.flush();
    expect(sent).toEqual([]);
    expect([local.length, session.length]).toEqual([0, 0]);

    consent.choose('granted');
    tracker.track('after');
    tracker.flush();
    expect(sent.flat().map((e) => e.eventName)).toEqual(['after']);
    expect(local.getItem('trk_anon_id')).toBe(sent[0][0].anonymousId);
  });

  it('forgets the ids and the unsent events when they withdraw', () => {
    browser();
    const { tracker, consent } = start();
    consent.choose('granted');
    tracker.track('unsent');

    consent.choose('denied');
    tracker.flush();
    expect(sent).toEqual([]);
    expect(local.getItem('trk_anon_id')).toBeNull();
    expect(session.getItem('trk_session')).toBeNull();
    // The choice itself stays, or they would be asked on every visit.
    expect(createTrackingConsent().get().choice).toBe('denied');
  });

  it('does not retry a failed batch after they withdraw', async () => {
    vi.useFakeTimers();
    browser();
    const failing = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 503 })),
    );
    vi.stubGlobal('fetch', failing);
    const { tracker, consent } = start();
    consent.choose('granted');
    tracker.track('a');
    tracker.flush();
    await vi.advanceTimersByTimeAsync(0);
    consent.choose('denied');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('drops the id a version without the gate had stored', () => {
    browser();
    local.setItem('trk_anon_id', 'old');
    start();
    expect(local.getItem('trk_anon_id')).toBeNull();
  });

  it.each([
    ['Global Privacy Control', { globalPrivacyControl: true }],
    ['Do Not Track', { doNotTrack: '1' }],
  ])('takes %s for a no, whatever was chosen here', (_name, signals) => {
    browser(signals);
    const { tracker, consent } = start(
      createTrackingConsent({ untilChosen: 'granted' }),
    );
    consent.choose('granted');
    tracker.track('a');
    tracker.flush();
    expect(consent.get()).toMatchObject({
      allowed: false,
      refusedByBrowser: true,
    });
    expect(sent).toEqual([]);
  });

  it('follows a choice made in another tab', () => {
    browser();
    const { consent } = start();
    const heard = vi.fn();
    consent.subscribe(heard);
    local.setItem('trk_consent', 'granted');
    win.dispatchEvent(
      Object.assign(new Event('storage'), { key: 'trk_consent' }),
    );
    expect(heard).toHaveBeenCalledTimes(1);
    expect(consent.get().allowed).toBe(true);
  });
});
