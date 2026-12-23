import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  CapabilityDisabledError,
  isInfraFailure,
} from '../../../infrastructure/capability';
import {
  CACHE,
  type CachePort,
} from '../../../infrastructure/cache/cache.port';
import { EMAIL_TEMPLATE } from '../../notification/constants/notification.constants';
import {
  NOTIFIER,
  type NotifierPort,
} from '../../notification/interfaces/notifier.port';
import { USER_EVENTS, USER_PROFILE_CACHE } from '../constants/user.constants';
import { UserRepository } from '../repositories/user.repository';
import type { UserDocument } from '../schemas/user.schema';
import { OnboardingService } from '../../onboarding/services/onboarding.service';
import {
  UserSearchService,
  type DirectoryEntry,
} from '../../user-directory/services/user-search.service';

interface Sink {
  name: string;
  run: Promise<unknown>;
}

/**
 * The durable side effects of user events: search index, similarity
 * vectors, profile cache, welcome email and onboarding follow-up.
 *
 * Version-safe: a nacked event can be redelivered after later ones of the
 * same user, so the event payload is never projected. The current user is
 * re-read and projected, and a user that is gone (soft-deleted) is purged:
 * an old identity.user.updated arriving after identity.user.deleted cannot bring it back.
 */
@Injectable()
export class UserProjectionService {
  private readonly logger = createLogger('user');

  constructor(
    private readonly users: UserRepository,
    private readonly search: UserSearchService,
    @Inject(NOTIFIER) private readonly notifier: NotifierPort,
    private readonly onboarding: OnboardingService,
    @Inject(CACHE) private readonly cache: CachePort,
  ) {}

  /** Applies one user event; throws when a sink failed, so it is redelivered. */
  async apply(
    eventType: string,
    tenantId: TenantId,
    userId: string,
  ): Promise<void> {
    switch (eventType) {
      case USER_EVENTS.CREATED:
      case USER_EVENTS.UPDATED: {
        const current = await this.users.findById(tenantId, userId);
        if (!current) await this.onDeleted(tenantId, userId);
        else if (eventType === USER_EVENTS.CREATED) {
          await this.onCreated(tenantId, userId, current);
        } else await this.onUpdated(tenantId, userId, current);
        return;
      }
      case USER_EVENTS.DELETED:
        await this.onDeleted(tenantId, userId);
        return;
      default:
        this.logger.warn('event-type-unknown', 'Unknown user event type', {
          'event.type': eventType,
        });
    }
  }

  /**
   * Runs every sink, then fails if any of them failed, so the broker
   * redelivers instead of acking an event with a sink missing. A sink whose
   * capability is switched off (CapabilityDisabledError) does not count as a
   * failure. A single failure replays every sink, so each is idempotent.
   * The failure is SERVICE_UNAVAILABLE (retried without spending a
   * redelivery) only when every failed sink failed because its dependency
   * was unreachable; any other sink error is retried within the budget,
   * then dead-lettered, so a sink bug cannot stall the subscription.
   */
  private async runSinks(label: string, sinks: Sink[]): Promise<void> {
    const results = await Promise.allSettled(sinks.map((t) => t.run));
    const failed = results
      .map((r, i) => ({ r, name: sinks[i].name }))
      .filter(
        (x): x is { r: PromiseRejectedResult; name: string } =>
          x.r.status === 'rejected' &&
          !(x.r.reason instanceof CapabilityDisabledError),
      );
    if (!failed.length) return;
    const detail = `${label}: ${failed
      .map((x) => `${x.name}: ${(x.r.reason as Error)?.message ?? 'unknown'}`)
      .join('; ')}`;
    if (failed.every((x) => isInfraFailure(x.r.reason))) {
      throw new AppError('SERVICE_UNAVAILABLE', { detail });
    }
    throw new Error(detail, { cause: failed[0].r.reason });
  }

  private async onCreated(tenantId: TenantId, userId: string, u: UserDocument) {
    await this.runSinks('user created', [
      ...this.search.indexSinks(tenantId, userId, directoryEntry(u)),
      { name: 'welcome-email', run: this.welcome(tenantId, userId) },
      // Idempotent by its workflow id; a failed start fails the event.
      { name: 'onboarding', run: this.onboarding.start(tenantId, userId) },
    ]);
    this.logger.info(
      'user-created-applied',
      'User created: indexed, welcomed and onboarding started',
      { tenantId, 'user.id': userId },
    );
  }

  /**
   * The welcome email job: the tenant and user only, rendered by
   * notification when it is sent, so the queue holds no address.
   * Its id is deterministic, so a redelivery cannot enqueue a second email.
   * BullMQ rejects ':' in a custom id (its key separator), so the separator
   * stays '-'.
   */
  private welcome(tenantId: TenantId, userId: string) {
    return this.notifier.queueEmail(
      tenantId,
      userId,
      EMAIL_TEMPLATE.WELCOME,
      `welcome-${userId}`,
    );
  }

  private async onUpdated(tenantId: TenantId, userId: string, u: UserDocument) {
    await this.cache.del(USER_PROFILE_CACHE.forTenant(tenantId, userId));
    await this.runSinks(
      'user updated',
      this.search.indexSinks(tenantId, userId, directoryEntry(u)),
    );
    this.logger.info(
      'user-updated-applied',
      'User updated: cache cleared and re-indexed',
      { tenantId, 'user.id': userId },
    );
  }

  private async onDeleted(tenantId: TenantId, userId: string) {
    await this.cache.del(USER_PROFILE_CACHE.forTenant(tenantId, userId));
    await this.runSinks(
      'user deleted',
      this.search.removeSinks(tenantId, userId),
    );
    this.logger.info('user-deleted-applied', 'User deleted: purged', {
      tenantId,
      'user.id': userId,
    });
  }
}

/** The profile fields the directory indexes; the document stays in this unit. */
function directoryEntry(u: UserDocument): DirectoryEntry {
  return {
    name: u.name,
    email: u.email,
    status: u.status,
    age: u.age,
    loginCount: u.loginCount,
  };
}
