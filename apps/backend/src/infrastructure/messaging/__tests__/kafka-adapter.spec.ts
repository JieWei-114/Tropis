import { Kafka, type Consumer } from 'kafkajs';
import { KafkaMessagingAdapter } from '../adapters/kafka/kafka-messaging.adapter';

// Races with a real broker, which the conformance suite hits only now and
// then.
describe('KafkaMessagingAdapter', () => {
  const admin = {
    connect: jest.fn(),
    disconnect: jest.fn(),
    createTopics: jest.fn(),
    fetchTopicMetadata: jest.fn(),
    fetchOffsets: jest.fn(),
    fetchTopicOffsets: jest.fn(),
    setOffsets: jest.fn(),
  };
  const clients: unknown[] = [];
  let adapter: KafkaMessagingAdapter;

  beforeEach(() => {
    clients.length = 0;
    for (const call of Object.values(admin)) {
      call.mockReset().mockResolvedValue(undefined);
    }
    // Offsets exist, so a group is not pinned to the end of its topic.
    admin.fetchOffsets.mockResolvedValue([
      { partitions: [{ partition: 0, offset: '0' }] },
    ]);
    const consumer = {
      events: { CRASH: 'consumer.crash' },
      on: jest.fn(),
      connect: jest.fn().mockResolvedValue(undefined),
      subscribe: jest.fn().mockResolvedValue(undefined),
      run: jest.fn().mockResolvedValue(undefined),
      disconnect: jest.fn().mockResolvedValue(undefined),
    };
    jest.spyOn(Kafka.prototype, 'admin').mockReturnValue(admin as never);
    jest.spyOn(Kafka.prototype, 'consumer').mockImplementation(function (
      this: Kafka,
    ) {
      clients.push(this);
      return consumer as unknown as Consumer;
    });
    adapter = new KafkaMessagingAdapter({
      brokers: ['127.0.0.1:9092'],
      clientId: 'test',
    });
  });
  afterEach(async () => {
    await adapter.close();
    jest.restoreAllMocks();
  });

  // kafkajs empties a group's offsets, which it keeps per client, whenever a
  // member joins; the member that was reading them crashed.
  it('gives two members of one group a Kafka client each', async () => {
    await adapter.subscribe('orders', 'billing', () => undefined);
    await adapter.subscribe('orders', 'billing', () => undefined);

    expect(new Set(clients).size).toBe(2);
  });

  it('waits for a new topic the broker does not know yet', async () => {
    // Arrange
    const unknown = Object.assign(
      new Error('This server does not host this topic-partition'),
      { type: 'UNKNOWN_TOPIC_OR_PARTITION', retriable: true },
    );
    // What kafkajs does when it is asked to wait for the leaders.
    admin.createTopics.mockImplementation(({ waitForLeaders = true }) =>
      waitForLeaders ? Promise.reject(unknown) : Promise.resolve(true),
    );
    admin.fetchTopicMetadata.mockRejectedValueOnce(unknown);

    // Act
    await adapter.subscribe('orders', 'billing', () => undefined);

    // Assert
    expect(clients).toHaveLength(1);
  });

  // The broker lists a new topic before it leads it; the subscription failed.
  it('waits for the broker to lead a topic it already lists', async () => {
    admin.fetchOffsets.mockResolvedValue([{ partitions: [] }]);
    admin.fetchTopicOffsets
      .mockRejectedValueOnce(
        Object.assign(new Error('This server is not the leader'), {
          type: 'NOT_LEADER_FOR_PARTITION',
          retriable: true,
        }),
      )
      .mockResolvedValue([{ partition: 0, offset: '7', high: '7', low: '0' }]);

    await adapter.subscribe('orders', 'billing', () => undefined);

    expect(admin.setOffsets).toHaveBeenCalledWith(
      expect.objectContaining({ partitions: [{ partition: 0, offset: '7' }] }),
    );
  });
});
