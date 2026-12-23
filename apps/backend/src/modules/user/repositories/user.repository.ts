import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { TenantId } from '../../../common/keyspace';
import type { DocumentsTransaction } from '../../../infrastructure/documents/documents.port';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import { sessionOf } from '../../../infrastructure/documents/transaction';
import { USER_REQUIRED_INDEXES } from '../constants/user.indexes';
import { User, UserDocument } from '../schemas/user.schema';
import type { KeysetPosition } from '@tropis/shared';

export interface PageResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** One keyset page and where the next one continues (null on the last). */
export interface KeysetPageResult<T> {
  data: T[];
  /** Live users of the tenant: counted on a full page, derived on the last. */
  total: number;
  next: KeysetPosition | null;
}

const LIVE = { deletedAt: null } as const;

/**
 * Users of one tenant. Every method takes the TenantId first; the base class
 * adds it to each filter and insert, and live reads also exclude
 * soft-deleted rows (`deletedAt: null`).
 */
@Injectable()
export class UserRepository
  extends TenantScopedRepository<User>
  implements OnModuleInit
{
  constructor(@InjectModel(User.name) model: Model<User>) {
    super(model);
  }

  /**
   * Refuses to boot without the unique indexes (constants/user.indexes.ts)
   * that keep two concurrent sign-ups from creating the same account. The
   * Mongo migrations build them; the app never drops an index.
   */
  onModuleInit(): Promise<void> {
    return assertIndexes(this.model, USER_REQUIRED_INDEXES);
  }

  create(
    tenantId: TenantId,
    data: Partial<User>,
    tx?: DocumentsTransaction,
  ): Promise<UserDocument> {
    return this.insert(tenantId, data, tx);
  }

  /**
   * Sets the given fields. `endSessions` also bumps tokenVersion, which
   * ends every access and refresh token issued before the change.
   */
  update(
    tenantId: TenantId,
    id: string,
    data: Partial<User>,
    tx?: DocumentsTransaction,
    options: { endSessions?: boolean } = {},
  ): Promise<UserDocument | null> {
    const update: Record<string, unknown> = { $set: data };
    if (options.endSessions) update.$inc = { tokenVersion: 1 };
    return this.findOneAndUpdate(tenantId, { _id: id, ...LIVE }, update, {
      session: sessionOf(tx),
    }).exec();
  }

  /** Replaces the roles and ends the user's sessions (tokenVersion + 1). */
  updateRoles(
    tenantId: TenantId,
    id: string,
    roles: User['roles'],
    tx?: DocumentsTransaction,
  ): Promise<UserDocument | null> {
    return this.update(tenantId, id, { roles }, tx, { endSessions: true });
  }

  /**
   * Writes every other live admin of the tenant inside `tx` and returns how
   * many there are. Two transactions that each demote a different admin
   * then write the same documents and conflict, so the last-admin check
   * cannot be passed by both (write skew).
   */
  async touchOtherAdmins(
    tenantId: TenantId,
    id: string,
    tx?: DocumentsTransaction,
  ): Promise<number> {
    const result = await this.model
      .updateMany(
        this.scope(tenantId, {
          _id: { $ne: id },
          roles: 'admin',
          status: 'active',
          ...LIVE,
        }) as never,
        { $set: { updatedAt: new Date() } } as never,
        { session: sessionOf(tx), timestamps: false } as never,
      )
      .exec();
    return result.modifiedCount;
  }

  /** Status, roles and token version only, read from the store (never cached). */
  findAccess(
    tenantId: TenantId,
    id: string,
  ): Promise<Pick<User, 'status' | 'roles' | 'tokenVersion'> | null> {
    return this.findOne(tenantId, { _id: id, ...LIVE })
      .select({ status: 1, roles: 1, tokenVersion: 1 })
      .lean<Pick<User, 'status' | 'roles' | 'tokenVersion'>>()
      .exec();
  }

  /** Includes passwordHash; for the current-password check only. */
  findByIdWithPassword(
    tenantId: TenantId,
    id: string,
  ): Promise<UserDocument | null> {
    return this.findOne(tenantId, { _id: id, ...LIVE })
      .select('+passwordHash')
      .exec();
  }

  /** Soft delete: sets deletedAt; the document stays for audit. */
  delete(
    tenantId: TenantId,
    id: string,
    tx?: DocumentsTransaction,
  ): Promise<UserDocument | null> {
    return this.findOneAndUpdate(
      tenantId,
      { _id: id, ...LIVE },
      { deletedAt: new Date() },
      { session: sessionOf(tx) },
    ).exec();
  }

  /**
   * Removes the personal data of up to `limit` users of the tenant deleted
   * before `before` and not yet anonymized; returns how many it changed (fewer
   * than `limit`: none left). The document stays, with its id, tenant, roles
   * and timestamps, so the audit trail and references to the id still
   * resolve; what identifies the person goes: email (made unique per id, as
   * the live-email index needs no slot for it), name, password hash, age, the
   * OAuth identity and the create request's key. Each update re-checks that
   * the row is still unanonymized, so two runs cannot both rewrite it.
   */
  async anonymizeDeleted(
    tenantId: TenantId,
    before: Date,
    limit: number,
  ): Promise<number> {
    const rows = await this.find(tenantId, {
      deletedAt: { $lt: before },
      anonymizedAt: null,
    })
      .select('_id')
      .limit(limit)
      .lean()
      .exec();
    const now = new Date();
    let changed = 0;
    for (const { _id } of rows) {
      const id = String(_id);
      const res = await this.updateOne(
        tenantId,
        { _id: id, deletedAt: { $lt: before }, anonymizedAt: null },
        {
          $set: {
            email: `deleted-${id}@anonymized.invalid`,
            name: 'Deleted user',
            anonymizedAt: now,
          },
          $unset: {
            passwordHash: '',
            age: '',
            provider: '',
            providerId: '',
            idempotencyKey: '',
            idempotencyRequester: '',
          },
        },
      ).exec();
      changed += res.modifiedCount;
    }
    return changed;
  }

  /**
   * Permanently removes the document. Writes no outbox event, so search and
   * vector copies survive; a GDPR erasure path must emit identity.user.deleted too.
   */
  hardDelete(tenantId: TenantId, id: string): Promise<UserDocument | null> {
    return this.findOneAndDelete(tenantId, { _id: id }).exec();
  }

  findByIds(tenantId: TenantId, ids: string[]): Promise<UserDocument[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.find(tenantId, { _id: { $in: ids }, ...LIVE }).exec();
  }

  async incrementLoginCount(tenantId: TenantId, id: string): Promise<void> {
    await this.updateOne(
      tenantId,
      { _id: id, ...LIVE },
      { $inc: { loginCount: 1 } },
    ).exec();
  }

  /**
   * Offset page, newest first; sorting keeps skip/limit pages disjoint.
   * `skip` defaults to the page's offset; an AIP-158 page token carries its
   * own. The total is counted only when this page cannot tell it: a page
   * that came back short is the last one, so the total is `skip` plus its
   * size, and the count query is skipped.
   */
  async findAll(
    tenantId: TenantId,
    page: number,
    limit: number,
    skip = (page - 1) * limit,
  ): Promise<PageResult<UserDocument>> {
    const data = await this.find(tenantId, LIVE)
      .sort({ _id: -1 })
      .skip(skip)
      .limit(limit)
      .exec();
    const total = await this.totalAround(tenantId, skip, limit, data.length);
    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /** Roles only, by _id ascending, so offset pages stay disjoint. */
  async findRolesPage(
    tenantId: TenantId,
    offset: number,
    limit: number,
  ): Promise<{ data: Pick<UserDocument, '_id' | 'roles'>[]; total: number }> {
    const data = await this.find(tenantId, LIVE)
      .select({ roles: 1 })
      .sort({ _id: 1 })
      .skip(offset)
      .limit(limit)
      .exec();
    const total = await this.totalAround(tenantId, offset, limit, data.length);
    return { data, total };
  }

  /**
   * The live total, given an offset page of `size` rows: known without a
   * query when the page is short (and not past the end), counted otherwise.
   */
  private async totalAround(
    tenantId: TenantId,
    skip: number,
    limit: number,
    size: number,
  ): Promise<number> {
    if (size < limit && (size > 0 || skip === 0)) return skip + size;
    return this.countDocuments(tenantId, LIVE).exec();
  }

  /**
   * Keyset page by _id, newest first (the order of findAll, so a client
   * switching from offset pages sees the same order): the rows after
   * `position.after`, read through USER_LIST_INDEX without skipping, so a
   * deep page costs what the first does and inserts or deletes between
   * calls neither repeat nor skip a row. One row past the limit says
   * whether another page exists. The total is counted only when this page
   * cannot tell it: on the last page it is the rows served before plus this
   * page's.
   */
  async findPage(
    tenantId: TenantId,
    limit: number,
    position?: KeysetPosition,
  ): Promise<KeysetPageResult<UserDocument>> {
    const filter: Record<string, unknown> = { ...LIVE };
    if (position) filter['_id'] = { $lt: position.after };
    const rows = await this.find(tenantId, filter)
      .sort({ _id: -1 })
      .limit(limit + 1)
      .exec();
    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;
    const served = (position?.served ?? 0) + data.length;
    const total = hasMore
      ? await this.countDocuments(tenantId, LIVE).exec()
      : served;
    const next = hasMore
      ? { after: data[data.length - 1]._id.toString(), served }
      : null;
    return { data, total, next };
  }

  findById(
    tenantId: TenantId,
    id: string,
    tx?: DocumentsTransaction,
  ): Promise<UserDocument | null> {
    return this.findOne(tenantId, { _id: id, ...LIVE })
      .session(sessionOf(tx) ?? null)
      .exec();
  }

  /** The live user a create request with this key already made, if any. */
  findByIdempotencyKey(
    tenantId: TenantId,
    requester: string,
    key: string,
  ): Promise<UserDocument | null> {
    return this.findOne(tenantId, {
      idempotencyRequester: requester,
      idempotencyKey: key,
      ...LIVE,
    }).exec();
  }

  findByEmail(tenantId: TenantId, email: string): Promise<UserDocument | null> {
    return this.findOne(tenantId, { email, ...LIVE }).exec();
  }

  /** Includes passwordHash; for AuthService only. */
  findByEmailWithPassword(
    tenantId: TenantId,
    email: string,
  ): Promise<UserDocument | null> {
    return this.findOne(tenantId, { email, ...LIVE })
      .select('+passwordHash')
      .exec();
  }

  findByProvider(
    tenantId: TenantId,
    provider: string,
    providerId: string,
  ): Promise<UserDocument | null> {
    return this.findOne(tenantId, { provider, providerId, ...LIVE }).exec();
  }
}
