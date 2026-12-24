import { EVENT_TYPES } from '@tropis/contracts-events';
import { CapabilityDisabledError } from '../../capability';
import { PoisonMessageError } from '../messaging.port';
import {
  eraseUserOf,
  OnUserErased,
  type UserErasedEvent,
} from '../user-erasure';
import { consumerHarness } from './consumer-harness';

describe('OnUserErased', () => {
  const erase = jest.fn();
  class Unit {
    @OnUserErased('test', 'test-sub')
    handle(event: UserErasedEvent): Promise<void> {
      return eraseUserOf(event, erase);
    }
  }
  let deliver: ReturnType<typeof consumerHarness>['deliver'];

  beforeEach(() => {
    erase.mockReset().mockResolvedValue(undefined);
    const h = consumerHarness();
    void h.register(new Unit());
    deliver = h.deliver;
  });

  // Deleting a user is reversible until the retention period ends; only the
  // erasure may destroy what is kept about them.
  it('runs for an erasure and for no other user event', async () => {
    const data = { userId: 'u1', tenantId: 'acme' };
    await deliver(data, { type: EVENT_TYPES.USER_UPDATED });
    await deliver(data, { type: EVENT_TYPES.USER_DELETED });
    expect(erase).not.toHaveBeenCalled();

    await deliver(data, { type: EVENT_TYPES.USER_ERASED });
    expect(erase.mock.calls).toEqual([['acme', 'u1']]);
  });

  it('fails the event while the store fails, so it is delivered again', async () => {
    erase.mockRejectedValue(new Error('down'));
    await expect(
      deliver({ userId: 'u1' }, { type: EVENT_TYPES.USER_ERASED }),
    ).rejects.toThrow('down');
  });

  it('has nothing to do where the store is switched off', async () => {
    erase.mockRejectedValue(new CapabilityDisabledError('olap', 'deleteRows'));
    await expect(
      deliver({ userId: 'u1' }, { type: EVENT_TYPES.USER_ERASED }),
    ).resolves.toBeUndefined();
  });

  it('dead-letters an erasure that names no user instead of acking it', async () => {
    await expect(
      deliver({}, { type: EVENT_TYPES.USER_ERASED }),
    ).rejects.toBeInstanceOf(PoisonMessageError);
    expect(erase).not.toHaveBeenCalled();
  });
});
