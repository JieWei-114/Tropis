import { CapabilityDisabledError } from '../../capability';
import {
  ConsumerRuntime,
  RESUBSCRIBE_BASE_MS,
  type ConsumerTarget,
} from '../consumer-runtime';
import type { MessageSubscription, MessagingPort } from '../messaging.port';

const TARGET: ConsumerTarget = {
  topic: 'user-events',
  subscription: 'user-sub',
  module: 'test',
};
const handler = () => Promise.resolve();

function subscription() {
  let stop: (err: unknown) => void = () => undefined;
  const close = jest.fn(() => Promise.resolve());
  const sub: MessageSubscription = {
    close,
    stopped: new Promise((resolve) => (stop = resolve)),
  };
  return { sub, close, stop: (err: unknown) => stop(err) };
}

function runtimeWith(subscribe: jest.Mock) {
  return new ConsumerRuntime({ subscribe } as unknown as MessagingPort);
}

describe('ConsumerRuntime', () => {
  afterEach(() => jest.useRealTimers());

  it('retries a failed subscribe with backoff and reports down until it succeeds', async () => {
    jest.useFakeTimers();
    const { sub } = subscription();
    const subscribe = jest
      .fn()
      .mockRejectedValueOnce(new Error('broker down'))
      .mockRejectedValueOnce(new Error('broker down'))
      .mockResolvedValue(sub);
    const runtime = runtimeWith(subscribe);

    runtime.start(TARGET, handler);
    await jest.advanceTimersByTimeAsync(0);
    expect((await runtime.health()).status).toBe('down');
    expect(runtime.status()[0]).toMatchObject({
      state: 'retrying',
      failures: 1,
    });

    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS);
    expect(subscribe).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS);
    expect(subscribe).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS);
    expect(subscribe).toHaveBeenCalledTimes(3);
    expect((await runtime.health()).status).toBe('up');
    await runtime.onModuleDestroy();
  });

  it('resubscribes when a running subscription stops on its own', async () => {
    jest.useFakeTimers();
    const first = subscription();
    const second = subscription();
    const subscribe = jest
      .fn()
      .mockResolvedValueOnce(first.sub)
      .mockResolvedValueOnce(second.sub);
    const runtime = runtimeWith(subscribe);

    runtime.start(TARGET, handler);
    await jest.advanceTimersByTimeAsync(0);
    expect(runtime.status()[0].state).toBe('running');

    first.stop(new Error('receive failed'));
    await jest.advanceTimersByTimeAsync(0);
    expect((await runtime.health()).status).toBe('down');
    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(runtime.status()[0].state).toBe('running');
    await runtime.onModuleDestroy();
    expect(second.close).toHaveBeenCalled();
  });

  it('stops retrying once closed', async () => {
    jest.useFakeTimers();
    const subscribe = jest.fn().mockRejectedValue(new Error('down'));
    const runtime = runtimeWith(subscribe);
    const handle = runtime.start(TARGET, handler);
    await jest.advanceTimersByTimeAsync(0);
    await handle.close();
    await jest.advanceTimersByTimeAsync(RESUBSCRIBE_BASE_MS * 100);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(runtime.status()).toEqual([]);
  });

  it('treats disabled messaging as nothing to run', async () => {
    const subscribe = jest
      .fn()
      .mockRejectedValue(new CapabilityDisabledError('messaging', 'subscribe'));
    const runtime = runtimeWith(subscribe);
    runtime.start(TARGET, handler);
    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.status()[0].state).toBe('disabled');
    expect((await runtime.health()).status).toBe('up');
  });

  it("hands the subscriber's own options to the broker", () => {
    const subscribe = jest.fn().mockResolvedValue(subscription().sub);
    runtimeWith(subscribe).start(
      { ...TARGET, type: 'key_shared', start: 'retained', concurrency: 2 },
      handler,
    );
    expect(subscribe).toHaveBeenCalledWith('user-events', 'user-sub', handler, {
      type: 'key_shared',
      start: 'retained',
      concurrency: 2,
    });
  });
});
