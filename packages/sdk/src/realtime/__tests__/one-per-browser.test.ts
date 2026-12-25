import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jwt } from '../../auth/__tests__/storage';
import { onePerBrowser, type Part } from '../one-per-browser';
import { lockManager } from './lock-manager';
import { sessionDouble } from './session-double';

/** A tab's document, whose visibility a test sets. */
function documentDouble() {
  const listeners = new Set<() => void>();
  return {
    visibilityState: 'visible',
    addEventListener: (_: string, run: () => void) => listeners.add(run),
    removeEventListener: (_: string, run: () => void) => listeners.delete(run),
    changed: () => listeners.forEach((run) => run()),
  };
}

describe('onePerBrowser', () => {
  const closes: (() => void)[] = [];
  let name = 0;

  beforeEach(() => {
    vi.stubGlobal('navigator', { locks: lockManager() });
    name += 1;
  });
  afterEach(() => {
    closes.splice(0).forEach((close) => close());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** One tab of a person; `state` is what it would tell a tab that comes. */
  const tab = (state: string, user = 'ann') => {
    const double = sessionDouble(jwt(600, { sub: user }));
    const stop = vi.fn();
    let tell: (message: string) => void = () => undefined;
    const lead = vi.fn((say: typeof tell) => {
      tell = say;
      return stop;
    });
    const part = {
      lead,
      state: () => state,
      hear: vi.fn(),
      forget: vi.fn(),
      look: vi.fn(),
    } satisfies Part<string>;
    const close = onePerBrowser(`test-${name}`, double.session, part);
    closes.push(close);
    return { ...part, ...double, stop, close, tell: (m: string) => tell(m) };
  };
  const leads = (of: ReturnType<typeof tab>, times = 1) =>
    vi.waitFor(() => expect(of.lead).toHaveBeenCalledTimes(times));
  const hears = (of: ReturnType<typeof tab>, message: string) =>
    vi.waitFor(() => expect(of.hear).toHaveBeenCalledWith(message));

  it('opens in one tab, which tells the others, and in the next when it closes', async () => {
    const first = tab('first');
    await leads(first);
    const second = tab('second');
    await hears(second, 'first');

    first.tell('news');
    await hears(second, 'news');
    expect(second.lead).not.toHaveBeenCalled();

    first.close();
    expect(first.stop).toHaveBeenCalledOnce();
    await leads(second);
  });

  it('keeps the tabs of two people apart', async () => {
    const ann = tab('of ann');
    const bob = tab('of bob', 'bob');

    await Promise.all([leads(ann), leads(bob)]);
    ann.tell('for ann');
    await new Promise((r) => setTimeout(r, 30));

    expect(bob.hear).not.toHaveBeenCalled();
  });

  it('forgets who left before it opens for who comes', async () => {
    const only = tab('state');
    await leads(only);

    only.session.setToken(jwt(600, { sub: 'ann', jti: 'renewed' }));
    expect(only.stop).not.toHaveBeenCalled();
    only.session.setToken(jwt(600, { sub: 'bob' }));

    expect(only.stop).toHaveBeenCalledOnce();
    expect(only.forget).toHaveBeenCalledOnce();
    await leads(only, 2);
  });

  it('is looked at while any of the tabs is', async () => {
    const [one, two] = [documentDouble(), documentDouble()];
    /** Runs what a tab does when its visibility changes, as that tab. */
    const turn = (of: typeof one, visibilityState: string) => {
      of.visibilityState = visibilityState;
      vi.stubGlobal('document', of);
      of.changed();
      vi.stubGlobal('document', one); // the leading tab's, for what it hears
    };
    vi.stubGlobal('document', one);
    const leading = tab('first');
    await leads(leading);
    vi.stubGlobal('document', two);
    const other = tab('second');
    vi.stubGlobal('document', one);
    await hears(other, 'first');

    turn(one, 'hidden');
    expect(leading.look).toHaveBeenLastCalledWith(true);
    turn(two, 'hidden');
    await vi.waitFor(() =>
      expect(leading.look).toHaveBeenLastCalledWith(false),
    );
    turn(two, 'visible');
    await vi.waitFor(() => expect(leading.look).toHaveBeenLastCalledWith(true));
  });

  it('takes over from a tab that sleeps, which steps back when it wakes', async () => {
    // A leading tab the browser put to sleep: it has the lock and is silent.
    const { locks } = navigator;
    const lost = vi.fn();
    locks
      .request(`test-${name}:ann`, {}, () => new Promise(() => undefined))
      .catch(lost);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const awake = tab('awake');
    await vi.advanceTimersByTimeAsync(2_900);
    expect(awake.lead).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    vi.useRealTimers();

    await leads(awake);
    expect(lost).toHaveBeenCalledOnce();

    // The same done to this one: it stops, and hears the tab that took it.
    void locks.request(
      `test-${name}:ann`,
      { steal: true },
      () => new Promise((r) => setTimeout(r, 20)),
    );
    await vi.waitFor(() => expect(awake.stop).toHaveBeenCalledOnce());
    await leads(awake, 2); // and is next when that one is gone
  });

  it('opens in every tab of a browser that has no locks', async () => {
    vi.stubGlobal('navigator', {});
    const first = tab('first');
    const second = tab('second');

    await Promise.all([leads(first), leads(second)]);
  });
});
