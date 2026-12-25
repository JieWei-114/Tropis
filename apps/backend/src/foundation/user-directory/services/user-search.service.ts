import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import { TenantContext } from '../../../kernel/tenant/tenant.context';
import { isValidObjectId } from '../../../kernel/utils/object-id';
import {
  SEARCH,
  type SearchPort,
} from '../../../infrastructure/search/search.port';
import { USER_ERROR_CODES } from '../../user/constants/user.constants';
import { UserService } from '../../user/services/user.service';
import {
  USER_SEARCH_INDEX,
  USER_SEARCH_MAPPING,
} from '../constants/user-directory.constants';
import type { IUserResponse } from '../../user/interfaces/user.interface';
import { UserSimilarityService } from './user-similarity.service';

/**
 * User discovery over the search and vector capabilities: full-text search,
 * similar users, and the index/vector projections the user consumer keeps
 * current. Separate from UserService so a role that only resolves users
 * (the internal tier) boots neither store.
 */
/** What the directory indexes of a user: the profile fields, never a credential. */
export interface DirectoryEntry {
  name?: string;
  email?: string;
  status: string;
  age?: number;
  loginCount?: number;
}

export interface UserPoint {
  userId: string;
  name: string;
  status: string;
  x: number;
  y: number;
}

@Injectable()
export class UserSearchService implements OnModuleInit {
  private readonly logger = createLogger('user-directory');

  constructor(
    @Inject(SEARCH) private readonly searchPort: SearchPort,
    private readonly similarity: UserSimilarityService,
    private readonly users: UserService,
    private readonly tenantCtx: TenantContext,
  ) {}

  async onModuleInit() {
    try {
      await this.searchPort.ensureIndex(USER_SEARCH_INDEX, USER_SEARCH_MAPPING);
    } catch (err) {
      this.logger.warn(
        'search-index-init-failed',
        'User search index init failed',
        {},
        err,
      );
    }
  }

  /**
   * Full-text search over this tenant's users only (the port filters by
   * tenant), best match first. The index finds them, the store answers: it
   * holds what the index does not (roles) and what changed since it was
   * written.
   */
  async search(query: string, size = 10): Promise<IUserResponse[]> {
    const result = await this.searchPort.query<{ id: string }>(
      this.tenantCtx.tenant,
      USER_SEARCH_INDEX,
      query,
      {
        fields: ['name^2', 'email'],
        fuzzy: true,
        size,
      },
    );
    return this.inOrder(result.hits.map((hit) => hit.id));
  }

  /** Users closest to `userId`, in distance order. */
  async findSimilar(userId: string, limit = 5): Promise<IUserResponse[]> {
    if (!isValidObjectId(userId)) {
      throw new AppError(USER_ERROR_CODES.NOT_FOUND);
    }
    const similar = await this.similarity.findSimilar(
      this.tenantCtx.tenant,
      userId,
      limit,
    );
    return this.inOrder(similar.map((s) => s.userId));
  }

  /** Every user as a point on a plane, alike ones close together. */
  async points(limit: number): Promise<UserPoint[]> {
    const tenantId = this.tenantCtx.tenant;
    let points: Awaited<ReturnType<UserSimilarityService['points']>>;
    try {
      points = await this.similarity.points(tenantId, limit);
    } catch (cause) {
      this.logger.warn(
        'points-unavailable',
        'User points unavailable; answering UNAVAILABLE',
        { tenantId },
        cause,
      );
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'The similarity map is unavailable',
        cause,
      });
    }
    const live = await this.users.findManyByIds(
      tenantId,
      points.map((p) => p.userId),
    );
    const byId = new Map(live.map((u) => [u.id, u]));
    return points.flatMap((p) => {
      const user = byId.get(p.userId);
      return user ? [{ ...p, name: user.name, status: user.status }] : [];
    });
  }

  /**
   * The live users with these ids, in this order: one query for all of them.
   * A user deleted since a read model was written is left out.
   */
  private async inOrder(ids: readonly string[]): Promise<IUserResponse[]> {
    if (!ids.length) return [];
    const found = await this.users.findManyByIds(this.tenantCtx.tenant, ids);
    const byId = new Map(found.map((u) => [u.id, u]));
    return ids
      .map((id) => byId.get(id))
      .filter((u): u is IUserResponse => Boolean(u));
  }

  /** Writes a user's current state to the index. */
  async index(
    tenantId: TenantId,
    userId: string,
    u: DirectoryEntry,
  ): Promise<void> {
    await this.searchPort.index(tenantId, USER_SEARCH_INDEX, userId, {
      id: userId,
      name: u.name ?? '',
      email: u.email ?? '',
      status: u.status,
      age: u.age ?? 0,
    });
  }

  /**
   * Has queries read the mapping this release declares, once every user of
   * every tenant was written to it.
   */
  async publish(): Promise<void> {
    await this.searchPort.publishIndex(USER_SEARCH_INDEX);
  }

  async remove(tenantId: TenantId, userId: string): Promise<void> {
    await this.searchPort.remove(tenantId, USER_SEARCH_INDEX, userId);
  }
}
