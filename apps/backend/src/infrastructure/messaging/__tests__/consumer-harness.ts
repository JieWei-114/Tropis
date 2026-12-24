import type { EventEnvelope } from '@tropis/contracts-events';
import type { ClaimState, DedupPort } from '../../dedup/dedup.port';
import { runInTenant } from '../../../kernel/tenant/tenant.context';
import { toTenantId, type DedupKey } from '../../../kernel/keyspace';
import type { DiscoveryService } from '@nestjs/core';
import { ConsumerRuntime } from '../consumer-runtime';
import { EventHandlersService } from '../event-handlers.service';
import { Idempotency } from '../idempotency';
import type { MessageHandler, MessagingPort } from '../messaging.port';

/** Dedup fake with real claim, owner and claim-state semantics. */
export function inMemoryDedup() {
  const keys = new Map<string, { owner: string; ttl: number }>();
  const owns = (key: string, owner?: string) =>
    keys.has(key) && (owner === undefined || keys.get(key)!.owner === owner);
  const claimStates = jest.fn(
    (ks: readonly string[], ttl: number, owner: string = '1') =>
      Promise.resolve(
        ks.map((key): ClaimState => {
          const marker = keys.get(key);
          if (!marker) {
            keys.set(key, { owner, ttl });
            return 'claimed';
          }
          if (owner !== '1' && marker.owner === owner) return 'claimed';
          return marker.ttl > ttl ? 'seen' : 'busy';
        }),
      ),
  );
  const claimMany = jest.fn(
    async (ks: readonly string[], ttl: number, owner: string = '1') =>
      (await claimStates(ks, ttl, owner)).map((s) => s === 'claimed'),
  );
  const extendMany = jest.fn(
    (ks: readonly string[], ttl: number, owner?: string) =>
      Promise.resolve(
        ks.map((key) => {
          if (!owns(key, owner)) return false;
          keys.get(key)!.ttl = ttl;
          return true;
        }),
      ),
  );
  const releaseMany = jest.fn((ks: readonly string[], owner?: string) =>
    Promise.resolve(
      ks.map((key) => {
        if (!owns(key, owner)) return false;
        keys.delete(key);
        return true;
      }),
    ),
  );
  return {
    keys,
    claimStates,
    claimMany,
    extendMany,
    releaseMany,
    claim: jest.fn(
      async (key: string, ttl: number, owner?: string) =>
        (await claimMany([key], ttl, owner))[0],
    ),
    extend: jest.fn(
      async (key: string, ttl: number, owner?: string) =>
        (await extendMany([key], ttl, owner))[0],
    ),
    release: jest.fn(
      async (key: string, owner?: string) =>
        (await releaseMany([key], owner))[0],
    ),
    health: jest.fn(),
  };
}

/**
 * A dedup fake that only answers claimMany: a key it does not win counts as
 * already handled (`seen`).
 */
function withClaimStates<
  D extends Pick<DedupPort, 'claimMany' | 'extendMany' | 'releaseMany'>,
>(dedup: D): D & Pick<DedupPort, 'claimStates'> {
  const own = (dedup as Partial<DedupPort>).claimStates;
  if (own) return dedup as D & Pick<DedupPort, 'claimStates'>;
  return Object.assign(dedup, {
    claimStates: async (
      keys: readonly DedupKey[],
      ttl: number,
      owner: string,
    ): Promise<ClaimState[]> =>
      (await dedup.claimMany(keys, ttl, owner)).map((won) =>
        won ? 'claimed' : 'seen',
      ),
  });
}

/**
 * The real consumer side over a messaging fake that captures each
 * subscription's handler: register() starts the @EventHandler methods of a
 * provider, as the worker role does; deliver() hands one (the last started, unless named) one decoded message inside the envelope's
 * tenant, as the adapters do.
 */
export function consumerHarness<
  D extends Pick<DedupPort, 'claimMany' | 'extendMany' | 'releaseMany'> =
    ReturnType<typeof inMemoryDedup>,
>(dedup: D = inMemoryDedup() as unknown as D) {
  const subscribed = new Map<string, MessageHandler>();
  let latest = '';
  const subscribe = jest.fn(
    (_topic: string, sub: string, fn: MessageHandler) => {
      subscribed.set(sub, fn);
      latest = sub;
      return Promise.resolve({ close: jest.fn() });
    },
  );
  const messaging = { subscribe } as unknown as MessagingPort;
  const runtime = new ConsumerRuntime(messaging);
  const idempotency = new Idempotency(
    withClaimStates(dedup) as unknown as DedupPort,
  );
  const handlers = new EventHandlersService(runtime, {} as DiscoveryService);
  const started = () => subscribe.mock.calls.length > 0;
  const deliver = (
    data: unknown,
    envelope: Partial<EventEnvelope> = {},
    tenant: string | null = 'acme',
    subscription = latest,
  ): Promise<void> => {
    const handler = subscribed.get(subscription);
    if (!handler) throw new Error('not subscribed');
    const full = {
      specversion: '1.0',
      id: 'env-1',
      source: '/test',
      type: 'test.thing.happened',
      time: new Date(0).toISOString(),
      datacontenttype: 'application/json',
      schemaversion: '1',
      ...(tenant && { tenantid: tenant }),
      ...envelope,
      data,
    } as EventEnvelope;
    const raw = Buffer.from(JSON.stringify(data));
    const run = () =>
      Promise.resolve(handler(raw, full, new AbortController().signal));
    return tenant ? runInTenant(toTenantId(tenant), run) : run();
  };
  const register = (instance: object) => handlers.register(instance);
  return {
    runtime,
    handlers,
    idempotency,
    register,
    dedup,
    subscribe,
    deliver,
    started,
  };
}
