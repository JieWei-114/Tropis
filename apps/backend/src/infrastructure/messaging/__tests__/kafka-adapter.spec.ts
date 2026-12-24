import { Kafka, type Consumer } from 'kafkajs';
import { KafkaMessagingAdapter } from '../adapters/kafka/kafka-messaging.adapter';

describe('KafkaMessagingAdapter', () => {
  afterEach(() => jest.restoreAllMocks());

  // kafkajs empties a group's offsets, which it keeps per client, whenever a
  // member joins. Two members on one client crashed now and then, depending
  // on which of them was faster, so the conformance suite rarely caught it.
  it('gives two members of one group a Kafka client each', async () => {
    // Arrange
    const clients: unknown[] = [];
    const consumer = {
      events: { CRASH: 'consumer.crash' },
      on: jest.fn(),
      connect: jest.fn().mockResolvedValue(undefined),
      subscribe: jest.fn().mockResolvedValue(undefined),
      run: jest.fn().mockResolvedValue(undefined),
      disconnect: jest.fn().mockResolvedValue(undefined),
    };
    jest.spyOn(Kafka.prototype, 'consumer').mockImplementation(function (
      this: Kafka,
    ) {
      clients.push(this);
      return consumer as unknown as Consumer;
    });
    const committed = [{ partitions: [{ partition: 0, offset: '0' }] }];
    jest.spyOn(Kafka.prototype, 'admin').mockReturnValue({
      connect: jest.fn().mockResolvedValue(undefined),
      disconnect: jest.fn().mockResolvedValue(undefined),
      createTopics: jest.fn().mockResolvedValue(true),
      fetchOffsets: jest.fn().mockResolvedValue(committed),
    } as never);
    const adapter = new KafkaMessagingAdapter({
      brokers: ['127.0.0.1:9092'],
      clientId: 'test',
    });

    // Act
    await adapter.subscribe('orders', 'billing', () => undefined);
    await adapter.subscribe('orders', 'billing', () => undefined);
    await adapter.close();

    // Assert
    expect(new Set(clients).size).toBe(2);
  });
});
