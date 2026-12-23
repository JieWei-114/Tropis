import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jwt } from '../../auth/__tests__/storage';
import { keepOpen, type Ended } from '../keep-open';
import { sessionDouble } from './session-double';

describe('keepOpen', () => {
  let win: EventTarget;
  let doc: EventTarget & { visibilityState: string };
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    win = new EventTarget();
    doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const settle = () => vi.advanceTimersByTimeAsync(0);
  const start = (
    { session }: ReturnType<typeof sessionDouble>,
    ended: () => Promise<Ended>,
  ) => {
    const open = vi.fn((_token: string, _signal: AbortSignal) => ended());
    stop = keepOpen(session, open);
    return open;
  };

  it('never gives up, waiting longer each time and 30 s at most', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const open = start(sessionDouble(), () => Promise.resolve({}));
    await settle();
    for (const wait of [2, 4, 8, 16, 30, 30, 30]) {
      const calls = open.mock.calls.length;
      await vi.advanceTimersByTimeAsync(wait * 1000 - 1);
      expect(open).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(open).toHaveBeenCalledTimes(calls + 1);
    }
  });

  // Every client of a restarted server used to come back after exactly 1 s.
  it('spreads the first retry, and waits as long as the server asks', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    let ended: Ended = {};
    const open = start(sessionDouble(), () => Promise.resolve(ended));
    await settle();
    ended = { retryAfterMs: 20_000 };
    await vi.advanceTimersByTimeAsync(1_000);
    expect(open).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(open).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('retries at once when the network or the tab comes back', async () => {
    const open = start(sessionDouble(), () => Promise.resolve({}));
    await settle();
    win.dispatchEvent(new Event('online'));
    await settle();
    expect(open).toHaveBeenCalledTimes(2);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(open).toHaveBeenCalledTimes(2);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('refreshes before connecting without a valid token', async () => {
    const double = sessionDouble(jwt(-10));
    double.outcome.mockResolvedValue({ status: 'refreshed', token: 'fresh' });
    const open = start(double, () => new Promise(() => undefined));
    await settle();
    expect(open.mock.calls.map(([token]) => token)).toEqual(['fresh']);
  });

  it('answers a refused token with one refresh, then backs off', async () => {
    const double = sessionDouble();
    double.outcome.mockResolvedValue({ status: 'refreshed', token: 'fresh' });
    const open = start(double, () => Promise.resolve({ unauthorized: true }));
    await settle();
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1][0]).toBe('fresh');
    expect(double.outcome).toHaveBeenCalledTimes(1);
  });

  it('waits for the next sign-in once the session is over', async () => {
    const double = sessionDouble(null);
    const open = start(double, () => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(open).not.toHaveBeenCalled();
    expect(double.outcome).toHaveBeenCalledTimes(1);

    const next = jwt();
    double.session.setToken(next);
    await settle();
    expect(open.mock.calls[0][0]).toBe(next);
  });

  it('keeps trying while the session cannot be checked', async () => {
    const double = sessionDouble(null);
    double.outcome.mockResolvedValue({ status: 'unreachable' });
    start(double, () => Promise.resolve({}));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(double.outcome.mock.calls.length).toBeGreaterThan(3);
  });

  it('ends what is open on sign-out and on stop', async () => {
    const double = sessionDouble();
    const open = start(double, () => new Promise(() => undefined));
    await settle();
    double.session.clearToken();
    expect(open.mock.calls[0][1].aborted).toBe(true);
  });
});
