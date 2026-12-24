import { EVENT_TYPES } from '@tropis/contracts-events';
import { consumerHarness } from '../../../infrastructure/messaging/__tests__/consumer-harness';
import type { OlapPort } from '../../../infrastructure/olap/olap.port';
import type { RealtimePort } from '../../../infrastructure/realtime/realtime.port';
import {
  TRACKING_ERASURE_SUBSCRIPTION,
  TRACKING_TABLE,
} from '../constants/tracking.constants';
import { TrackingErasureProcessor } from '../processors/tracking-erasure.processor';
import { TrackingRepository } from '../repositories/tracking.repository';
import { TrackingSinkService } from '../services/tracking-sink.service';

/** The consumer down to the store calls; only the store is a fake. */
function setup() {
  const olap = {
    query: jest.fn().mockResolvedValue([{ id: 'browser-1' }]),
    deleteRows: jest.fn().mockResolvedValue(undefined),
  };
  const h = consumerHarness();
  const processor = new TrackingErasureProcessor(
    h.consumer,
    new TrackingSinkService(
      new TrackingRepository(olap as unknown as OlapPort),
      {} as RealtimePort,
    ),
  );
  processor.onModuleInit();
  const erased = () =>
    h.deliver({ userId: 'u1' }, { type: EVENT_TYPES.USER_ERASED });
  return { olap, h, processor, erased };
}

describe('Tracking erasure', () => {
  it("deletes the user's rows and their signed-out browsers' in one statement", async () => {
    // Arrange
    const { olap, h, erased } = setup();

    // Act
    await erased();

    // Assert
    expect(h.subscribe.mock.calls[0][1]).toBe(TRACKING_ERASURE_SUBSCRIPTION);
    expect(olap.deleteRows).toHaveBeenCalledTimes(1);
    expect(olap.deleteRows).toHaveBeenCalledWith(
      'acme',
      TRACKING_TABLE,
      expect.stringContaining("user_id = ''"),
      { user: 'u1', browsers: ['browser-1'] },
    );
  });

  // Without the browsers the delete would leave their rows behind for good.
  it('deletes nothing when the browsers cannot be read, and fails the event', async () => {
    const { olap, erased } = setup();
    olap.query.mockRejectedValue(new Error('down'));
    await expect(erased()).rejects.toThrow('down');
    expect(olap.deleteRows).not.toHaveBeenCalled();
  });

  it('stops consuming with the module', async () => {
    const { h, processor } = setup();
    await processor.onModuleDestroy();
    expect(h.consumer.status()).toEqual([]);
  });
});
