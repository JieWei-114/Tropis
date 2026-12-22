import { AppError } from '../../../common/errors';
import {
  deliver,
  SubscriptionProgress,
  type Delivery,
} from '../messaging.delivery';

/** A downstream answering 503 for this one record: classified infra. */
const unavailable = () => new AppError('SERVICE_UNAVAILABLE');

function delivery(
  attempt: Delivery['attempt'],
  extra: Partial<Delivery> = {},
): Delivery {
  return {
    attempt,
    redelivery: { maxRedeliveries: 2, redeliveryDelayMs: 1 },
    closed: new AbortController().signal,
    labels: { system: 'test', destination: 't', subscription: 's' },
    fields: {},
    deferIsolationMs: 20,
    ...extra,
  };
}

describe('deliver: deferring on an unavailable dependency', () => {
  // Reproduces the gap: a message that kept failing as "dependency down"
  // deferred forever, never reached the dead-letter topic and held its key,
  // and the slots of the messages queued behind it, for good.
  it('counts the failures of a message that defers while others are handled', async () => {
    const progress = new SubscriptionProgress();
    // Other messages of the subscription keep getting through.
    const others = setInterval(() => progress.handled(), 2);
    try {
      const outcome = await deliver(
        delivery(() => Promise.reject(unavailable()), { progress }),
      );
      expect(outcome).toMatchObject({
        kind: 'dead-letter',
        reason: 'exhausted',
      });
    } finally {
      clearInterval(others);
    }
  });

  it('keeps waiting through an outage, when nothing else gets through', async () => {
    const progress = new SubscriptionProgress();
    const closing = new AbortController();
    let attempts = 0;
    const outcome = deliver(
      delivery(
        () => {
          attempts += 1;
          return Promise.reject(unavailable());
        },
        { progress, closed: closing.signal },
      ),
    );
    await new Promise((r) => setTimeout(r, 200));
    closing.abort();
    await expect(outcome).resolves.toEqual({ kind: 'closed' });
    expect(attempts).toBeGreaterThan(3); // well past the redelivery budget
  });

  it('records a handled message as progress', async () => {
    const progress = new SubscriptionProgress();
    const before = Date.now() - 1;
    await deliver(delivery(() => Promise.resolve(), { progress }));
    expect(progress.handledSince(before)).toBe(true);
  });
});
