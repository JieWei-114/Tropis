import { Injectable, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { TenantId } from '../../../kernel/keyspace';
import { ConsumerRuntime } from '../consumer-runtime';
import type { ConsumedEvent } from '../event-decoder';
import {
  EventHandler,
  type ConditionalConsumer,
} from '../event-handler.decorator';
import { EventHandlersService } from '../event-handlers.service';
import { deliveryDecision } from '../messaging.delivery';
import { consumerHarness } from './consumer-harness';

const TARGET = { topic: 'user-events', module: 'test' };

class Consumer {
  constructor(private readonly on: (event: unknown) => Promise<void>) {}

  @EventHandler({ ...TARGET, subscription: 'user-sub' })
  handle(event: ConsumedEvent<object>): Promise<void> {
    return this.on(event);
  }
}

describe('EventHandler events', () => {
  function started() {
    const h = consumerHarness();
    const handle = jest.fn(() => Promise.resolve());
    void h.register(new Consumer(handle));
    return { ...h, handle };
  }

  it('dead-letters a body that is not a JSON object at once', async () => {
    // Arrange
    const h = started();

    // Act
    const err = await h.deliver('not an object').catch((e: unknown) => e);

    // Assert
    expect(deliveryDecision(err)).toBe('dead-letter');
    expect(h.handle).not.toHaveBeenCalled();
  });

  it('dead-letters an event without a tenant at once', async () => {
    const h = started();
    const err = await h.deliver({ a: 1 }, {}, null).catch((e: unknown) => e);
    expect(deliveryDecision(err)).toBe('dead-letter');
    expect(h.handle).not.toHaveBeenCalled();
  });

  // The event contracts (proto/events/v1): data of the wrong shape cannot be
  // handled by any retry; a field the consumer does not know is a newer
  // publisher's addition and is let through.
  it('dead-letters data that does not match its event contract at once', async () => {
    const h = started();
    const err = await h
      .deliver(
        { userId: 42, tenantId: 'acme' },
        { type: 'identity.user.deleted' },
      )
      .catch((e: unknown) => e);
    expect(deliveryDecision(err)).toBe('dead-letter');
    expect((err as Error).message).toMatch(/identity\.user\.deleted/);
    expect(h.handle).not.toHaveBeenCalled();
  });

  it('hands over contracted data with unknown fields as it came, absent fields absent', async () => {
    const h = started();
    const sent = { userId: 'u1', tenantId: 'acme', addedLater: true };
    await h.deliver(sent, { type: 'user.deleted' });
    expect(h.handle).toHaveBeenCalledWith(
      expect.objectContaining({ data: sent }),
    );
  });

  it('passes the attempt signal to the handler', async () => {
    const h = started();
    await h.deliver({ a: 1 });
    expect(h.handle).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: expect.any(AbortSignal) as unknown,
      }),
    );
  });

  it('drops an event whose data names another tenant than its envelope', async () => {
    const h = started();
    await expect(h.deliver({ tenantId: 'globex' })).resolves.toBeUndefined();
    expect(h.handle).not.toHaveBeenCalled();
  });

  it('hands an event of no tenant to a platform handler, and to no other', async () => {
    // Arrange
    const h = consumerHarness();
    const seen: unknown[] = [];
    class Platform {
      @EventHandler({ ...TARGET, subscription: 'platform-sub', platform: true })
      handle(event: ConsumedEvent<object, TenantId | null>): Promise<void> {
        seen.push(event.tenantId);
        return Promise.resolve();
      }
    }
    await h.register(new Platform());

    // Act
    await h.deliver({ a: 1 }, {}, null);
    await h.deliver({ a: 1 });
    // A tenant that is there but is not one was lost, not left out.
    const err = await h
      .deliver({ a: 1 }, { tenantid: 'not a tenant' }, null)
      .catch((e: unknown) => e);

    // Assert
    expect(seen).toEqual([null, 'acme']);
    expect(deliveryDecision(err)).toBe('dead-letter');
  });

  it('runs one method for several subscriptions, telling it which', async () => {
    const h = consumerHarness();
    const seen: string[] = [];
    class Several {
      @EventHandler(
        { ...TARGET, subscription: 'a-sub' },
        { ...TARGET, subscription: 'b-sub' },
      )
      handle({ subscription }: ConsumedEvent<object>): Promise<void> {
        seen.push(subscription);
        return Promise.resolve();
      }
    }
    await h.register(new Several());
    await h.deliver({}, {}, 'acme', 'a-sub');
    await h.deliver({}, {}, 'acme', 'b-sub');
    expect(seen).toEqual(['a-sub', 'b-sub']);
  });
});

describe('EventHandlersService', () => {
  it('finds the handlers of every provider in the process, once each', async () => {
    // Arrange
    @Injectable()
    class Found {
      @EventHandler({ ...TARGET, subscription: 'found-sub' })
      handle(event: ConsumedEvent<object>): Promise<void> {
        void event;
        return Promise.resolve();
      }
    }
    @Module({
      providers: [Found, { provide: 'ALIAS', useExisting: Found }],
    })
    class Feature {}
    const runtime = { start: jest.fn() };
    const app = await Test.createTestingModule({
      imports: [DiscoveryModule, Feature],
      providers: [
        EventHandlersService,
        { provide: ConsumerRuntime, useValue: runtime },
      ],
    }).compile();

    // Act
    await app.init();

    // Assert
    expect(runtime.start).toHaveBeenCalledTimes(1);
    expect(runtime.start).toHaveBeenCalledWith(
      expect.objectContaining({ subscription: 'found-sub' }),
      expect.any(Function),
    );
    await app.close();
  });

  it('subscribes nothing when it stops while a consumer is being asked', async () => {
    // Arrange
    let answer!: (consume: boolean) => void;
    class Slow implements ConditionalConsumer {
      shouldConsume(): Promise<boolean> {
        return new Promise((resolve) => (answer = resolve));
      }
      @EventHandler({ ...TARGET, subscription: 'slow-sub' })
      handle(event: ConsumedEvent<object>): Promise<void> {
        void event;
        return Promise.resolve();
      }
    }
    const h = consumerHarness();
    const registered = h.register(new Slow());

    // Act
    h.handlers.onModuleDestroy();
    answer(true);
    await registered;

    // Assert
    expect(h.started()).toBe(false);
  });
});
