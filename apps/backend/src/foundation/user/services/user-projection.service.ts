import { Inject, Injectable } from '@nestjs/common';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import { CapabilityDisabledError } from '../../../infrastructure/capability';
import {
  CACHE,
  type CachePort,
} from '../../../infrastructure/cache/cache.port';
import { EMAIL_TEMPLATE } from '../../notification/constants/notification.constants';
import {
  NOTIFIER,
  type NotifierPort,
} from '../../notification/interfaces/notifier.port';
import type {
  RebuildableProjection,
  UserEffect,
} from '../constants/user-effects.constants';
import {
  REBUILD_CONCURRENCY,
  REBUILD_WRITES_MAX,
} from '../constants/user-rebuild.constants';
import { USER_EVENTS, USER_PROFILE_CACHE } from '../constants/user.constants';
import { UserRepository } from '../repositories/user.repository';
import type { UserDocument } from '../schemas/user.schema';
import { OnboardingService } from '../../onboarding/services/onboarding.service';
import {
  UserSearchService,
  type DirectoryEntry,
} from '../../user-directory/services/user-search.service';
import { UserReadModels } from './user-read-models.service';
import { UserAvatarService } from './user-avatar.service';
import { UserSimilarityService } from '../../user-directory/services/user-similarity.service';

const KNOWN_TYPES: ReadonlySet<string> = new Set(Object.values(USER_EVENTS));

/**
 * The durable effects of user events (user-effects.constants.ts), each applied
 * on its own.
 *
 * Version-safe: a nacked event can be redelivered after later ones of the
 * same user, so the event payload is never projected. The current user is
 * re-read and projected, and a user that is gone (soft-deleted) is purged:
 * an old identity.user.updated arriving after identity.user.deleted cannot
 * bring it back.
 */
@Injectable()
export class UserProjectionService {
  private readonly logger = createLogger('user');

  constructor(
    private readonly users: UserRepository,
    private readonly search: UserSearchService,
    private readonly similarity: UserSimilarityService,
    @Inject(NOTIFIER) private readonly notifier: NotifierPort,
    private readonly onboarding: OnboardingService,
    @Inject(CACHE) private readonly cache: CachePort,
    private readonly avatars: UserAvatarService,
    private readonly readModels: UserReadModels,
  ) {}

  /**
   * Applies one effect of one event. A failure is thrown, so the event is
   * redelivered to this effect alone; every effect is safe to repeat. One
   * whose capability is switched off has nothing to do.
   */
  async apply(
    effect: UserEffect | RebuildableProjection,
    eventType: string,
    tenantId: TenantId,
    userId: string,
  ): Promise<void> {
    if (!KNOWN_TYPES.has(eventType)) {
      this.logger.warn('event-type-unknown', 'Unknown user event type', {
        'event.type': eventType,
      });
      return;
    }
    try {
      await this.run(effect, eventType, tenantId, userId);
    } catch (err) {
      if (err instanceof CapabilityDisabledError) return;
      throw err;
    }
    this.logger.debug('effect-applied', 'User event applied', {
      tenantId,
      'user.id': userId,
      'user.effect': effect,
      'event.type': eventType,
    });
  }

  /**
   * Writes one page of a read model from the current users, a few at a time,
   * and returns the ids it covered.
   */
  async rebuildPage(
    projection: RebuildableProjection,
    tenantId: TenantId,
    after: string | undefined,
    size: number,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const ids = await this.users.idsAfter(tenantId, after, size);
    for (let i = 0; i < ids.length; i += REBUILD_CONCURRENCY) {
      signal?.throwIfAborted();
      await Promise.all(
        ids
          .slice(i, i + REBUILD_CONCURRENCY)
          .map((id) => this.rebuildOne(projection, tenantId, id)),
      );
    }
    return ids;
  }

  /**
   * Writes one user, and again when they changed meanwhile: an event handled
   * between the read and the write has already stored the newer state, and no
   * later event would put it back.
   */
  private async rebuildOne(
    projection: RebuildableProjection,
    tenantId: TenantId,
    id: string,
  ): Promise<void> {
    let before = await this.stateOf(tenantId, id);
    for (let write = 1; write <= REBUILD_WRITES_MAX; write += 1) {
      await this.apply(projection, USER_EVENTS.UPDATED, tenantId, id);
      const now = await this.stateOf(tenantId, id);
      if (now === before) return;
      before = now;
    }
    throw new Error(`User ${id} kept changing while it was rebuilt`);
  }

  /** When the user last changed; undefined once deleted. */
  private async stateOf(
    tenantId: TenantId,
    id: string,
  ): Promise<number | undefined> {
    const user = await this.users.findById(tenantId, id);
    return user ? (user.updatedAt?.getTime() ?? 0) : undefined;
  }

  private async run(
    effect: UserEffect | RebuildableProjection,
    eventType: string,
    tenantId: TenantId,
    userId: string,
  ): Promise<void> {
    if (effect === 'user-profile-cache') {
      await this.cache.del(USER_PROFILE_CACHE.forTenant(tenantId, userId));
      return;
    }
    if (effect === 'user-avatars') {
      if (eventType !== USER_EVENTS.ERASED) return;
      await this.avatars.removeAll(tenantId, userId);
      return;
    }
    if (effect === 'membership-graph') {
      const model = this.readModels.find(effect);
      if (!model) throw new Error(`Nobody registered the read model ${effect}`);
      const user = await this.users.readModelUser(tenantId, userId);
      if (user) await model.writeUser(tenantId, user);
      return;
    }
    const current =
      eventType === USER_EVENTS.DELETED || eventType === USER_EVENTS.ERASED
        ? null
        : await this.users.findById(tenantId, userId);
    switch (effect) {
      case 'user-search':
        await (current
          ? this.search.index(tenantId, userId, directoryEntry(current))
          : this.search.remove(tenantId, userId));
        return;
      case 'user-similarity':
        await (current
          ? this.similarity.upsert(tenantId, userId, directoryEntry(current))
          : this.similarity.remove(tenantId, userId));
        return;
      case 'user-welcome-email':
        if (!current || eventType !== USER_EVENTS.CREATED) return;
        // The tenant and user only, rendered by notification when it is sent,
        // so the queue holds no address. The id is deterministic, so a
        // redelivery cannot enqueue a second email; BullMQ rejects ':' in it.
        await this.notifier.queueEmail(
          tenantId,
          userId,
          EMAIL_TEMPLATE.WELCOME,
          `welcome-${userId}`,
        );
        return;
      case 'user-onboarding':
        if (!current || eventType !== USER_EVENTS.CREATED) return;
        // Idempotent by its workflow id.
        await this.onboarding.start(tenantId, userId);
    }
  }
}

/** The profile fields the directory indexes; the document stays in this unit. */
function directoryEntry(u: UserDocument): Required<DirectoryEntry> {
  return {
    name: u.name ?? '',
    email: u.email ?? '',
    status: u.status,
    age: u.age ?? 0,
    loginCount: u.loginCount ?? 0,
  };
}
