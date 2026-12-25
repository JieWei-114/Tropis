import type { Model } from 'mongoose';
import { EVENT_TYPES } from '@tropis/contracts-events';
import { consumerHarness } from '../../../infrastructure/messaging/__tests__/consumer-harness';
import type { OlapPort } from '../../../infrastructure/olap/olap.port';
import {
  ANALYTICS_ERASURE_SUBSCRIPTION,
  ANALYTICS_EVENTS_TABLE,
} from '../constants/analytics.constants';
import { AnalyticsErasureProcessor } from '../processors/analytics-erasure.processor';
import { AnalyticsRepository } from '../repositories/analytics.repository';
import { EventLogRepository } from '../repositories/event-log.repository';
import { EventLog } from '../schemas/event-log.schema';
import { AnalyticsSinkService } from '../services/analytics-sink.service';

/** The consumer down to the store calls; only the two stores are fakes. */
function setup() {
  const olap = { deleteRows: jest.fn().mockResolvedValue(undefined) };
  const exec = jest.fn().mockResolvedValue({ deletedCount: 1 });
  // The log is shorter than one step.
  const page = { exec: jest.fn().mockResolvedValue([]) };
  const find = {};
  for (const step of ['sort', 'skip', 'limit', 'select', 'lean']) {
    Object.assign(find, { [step]: () => ({ ...find, ...page }) });
  }
  const model = { deleteMany: jest.fn(() => ({ exec })), find: () => find };
  const h = consumerHarness();
  const processor = new AnalyticsErasureProcessor(
    new AnalyticsSinkService(
      new AnalyticsRepository(olap as unknown as OlapPort),
      new EventLogRepository(model as unknown as Model<EventLog>),
    ),
  );
  void h.register(processor);
  const erased = () =>
    h.deliver({ userId: 'u1' }, { type: EVENT_TYPES.USER_ERASED });
  return { olap, exec, model, h, erased };
}

describe('Analytics erasure', () => {
  it("deletes the user's events from both stores, in their tenant", async () => {
    // Arrange
    const { olap, model, h, erased } = setup();

    // Act
    await erased();

    // Assert
    expect(h.subscribe.mock.calls[0][1]).toBe(ANALYTICS_ERASURE_SUBSCRIPTION);
    expect(model.deleteMany.mock.calls).toEqual([
      [expect.objectContaining({ tenantId: 'acme', userId: 'u1' })],
    ]);
    expect(olap.deleteRows).toHaveBeenCalledWith(
      'acme',
      ANALYTICS_EVENTS_TABLE,
      'user_id = {user:String}',
      { user: 'u1' },
      'u1',
    );
  });

  // An event acked after one store of two would leave the other's rows, and a
  // store that keeps failing must not keep the other from being erased.
  it.each(['log', 'olap'])(
    'fails the event while the %s store fails, so both are tried again',
    async (store) => {
      const { olap, exec, erased } = setup();
      (store === 'log' ? exec : olap.deleteRows).mockRejectedValue(
        new Error('down'),
      );
      await expect(erased()).rejects.toThrow('down');
      expect(exec).toHaveBeenCalled();
      expect(olap.deleteRows).toHaveBeenCalled();
    },
  );
});
