import { CapabilityDisabledError } from '../../capability';
import { DisabledMessagingAdapter } from '../adapters/disabled/disabled-messaging.adapter';
import { toKafkaTopic } from '../adapters/kafka/kafka-messaging.adapter';
import type { MessagingPort } from '../messaging.port';
import { toPulsarTopic } from '../adapters/pulsar/pulsar-messaging.adapter';

describe('broker topic names', () => {
  it("maps a logical topic into the environment's namespace on Pulsar", () => {
    expect(toPulsarTopic('user-events', 'tropis/staging')).toBe(
      'persistent://tropis/staging/user-events',
    );
    expect(toPulsarTopic('persistent://t/ns/x', 'tropis/staging')).toBe(
      'persistent://t/ns/x',
    );
  });

  it('keeps logical names on Kafka and maps Pulsar-style ones', () => {
    expect(toKafkaTopic('user-events')).toBe('user-events');
    expect(toKafkaTopic('persistent://public/default/user-events-DLQ')).toBe(
      'public.default.user-events-DLQ',
    );
    expect(() => toKafkaTopic('bad topic')).toThrow();
  });
});

describe('DisabledMessagingAdapter', () => {
  it('rejects publish/subscribe and reports disabled', async () => {
    const broker = new DisabledMessagingAdapter();
    const port: MessagingPort = broker;
    await expect(port.publish(null, 't', {})).rejects.toBeInstanceOf(
      CapabilityDisabledError,
    );
    await expect(
      port.subscribe('t', 's', () => undefined),
    ).rejects.toBeInstanceOf(CapabilityDisabledError);
    await expect(port.close()).resolves.toBeUndefined();
    expect((await broker.health()).status).toBe('disabled');
  });
});
