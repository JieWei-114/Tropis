import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { DedupKey } from '../../kernel/keyspace';
import { createLogger } from '../../kernel/observability/logger';
import { DEDUP, type DedupPort } from '../dedup/dedup.port';
import {
  MESSAGING_HANDLER_TIMEOUT_MS,
  RetryLaterError,
} from './messaging.port';

/**
 * How long a dedup claim lasts without renewal. The work renews it every
 * third of this while it runs, so an attempt abandoned at the handler
 * timeout that is still running keeps it: its retry finds the claim taken
 * and waits, rather than running the work a second time alongside it. A pod
 * killed mid-handler renews nothing, so its claim expires after this; the
 * broker redelivers at once, the redelivery finds the claim busy and is
 * retried, without spending a redelivery, until then.
 */
export const CONSUMER_CLAIM_TTL_SECONDS = 30;

/** How long a handled event stays marked as seen. Far above the claim TTL. */
export const CONSUMER_SEEN_TTL_SECONDS = 24 * 60 * 60;

/** Startup check of the timeouts' order (see CONSUMER_CLAIM_TTL_SECONDS). */
export function assertConsumerTimeouts(
  handlerTimeoutMs: number,
  claimTtlSeconds: number,
  seenTtlSeconds: number,
): void {
  if (handlerTimeoutMs >= claimTtlSeconds * 1000) {
    throw new Error(
      'The messaging handler timeout must stay below the consumer claim TTL',
    );
  }
  if (claimTtlSeconds >= seenTtlSeconds) {
    throw new Error('The consumer claim TTL must stay below the seen TTL');
  }
}

assertConsumerTimeouts(
  MESSAGING_HANDLER_TIMEOUT_MS,
  CONSUMER_CLAIM_TTL_SECONDS,
  CONSUMER_SEEN_TTL_SECONDS,
);

export interface OnceOptions {
  /** How long the event stays marked as seen once handled. */
  seenTtlSeconds?: number;
}

/**
 * Claim-then-commit on dedup keys. Each key is claimed for
 * CONSUMER_CLAIM_TTL_SECONDS under a token of this attempt before the work; on
 * success the claims are extended to the seen window, on failure released and
 * the error rethrown, so the retry runs again instead of being skipped. A key
 * another attempt still holds (a crashed or abandoned attempt) is not skipped
 * either: the call throws RetryLaterError, retried without spending a
 * redelivery until that claim is settled or expires. Extend and release are
 * owner-checked, so an attempt whose claim expired never touches the claim of
 * the next one.
 */
@Injectable()
export class Idempotency {
  constructor(@Inject(DEDUP) private readonly dedup: DedupPort) {}

  /** Runs `work` once per key; false when the key was already handled. */
  async once(
    key: DedupKey,
    work: () => Promise<void>,
    options: OnceOptions = {},
  ): Promise<boolean> {
    const fresh = await this.onceEach(
      [key],
      (k) => k,
      () => work(),
      options,
    );
    return fresh.length > 0;
  }

  /**
   * Runs `work` with the items whose key no earlier attempt handled; returns
   * them. Nothing runs when every item was handled already.
   */
  async onceEach<E>(
    items: readonly E[],
    keyOf: (item: E) => DedupKey,
    work: (fresh: E[]) => Promise<void>,
    options: OnceOptions = {},
  ): Promise<E[]> {
    if (!items.length) return [];
    const owner = randomUUID();
    const keys = items.map(keyOf);
    const states = await this.dedup.claimStates(
      keys,
      CONSUMER_CLAIM_TTL_SECONDS,
      owner,
    );
    const fresh = items.filter((_, i) => states[i] === 'claimed');
    const claimed = keys.filter((_, i) => states[i] === 'claimed');
    if (states.includes('busy')) {
      // Another attempt may still be doing this work: skipping it would ack
      // an event that may never complete, running it would do it twice.
      await this.dedup.releaseMany(claimed, owner).catch(() => undefined);
      throw new RetryLaterError(
        'Another attempt still holds the dedup claim of this event',
      );
    }
    if (!fresh.length) return [];
    const renew = setInterval(
      () =>
        void this.dedup
          .extendMany(claimed, CONSUMER_CLAIM_TTL_SECONDS, owner)
          .catch((err: unknown) =>
            createLogger('messaging').warn(
              'dedup-renew-failed',
              'Dedup claim not renewed; a retry may start alongside this attempt once it expires',
              {},
              err,
            ),
          ),
      (CONSUMER_CLAIM_TTL_SECONDS * 1000) / 3,
    );
    try {
      await work(fresh);
    } catch (err) {
      clearInterval(renew);
      await this.dedup
        .releaseMany(claimed, owner)
        .catch((releaseErr: unknown) =>
          createLogger('messaging').error(
            'dedup-release-failed',
            'Dedup claims not released; the redelivery is dropped as a duplicate until they expire',
            releaseErr,
          ),
        );
      throw err;
    }
    clearInterval(renew);
    const seen = options.seenTtlSeconds ?? CONSUMER_SEEN_TTL_SECONDS;
    await this.dedup
      .extendMany(claimed, seen, owner)
      .catch((err: unknown) =>
        createLogger('messaging').warn(
          'dedup-extend-failed',
          'Seen markers not extended; a redelivery may be handled again',
          {},
          err,
        ),
      );
    return fresh;
  }
}
