import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { TenantId } from '../../../kernel/keyspace';
import type { DocumentsTransaction } from '../../../infrastructure/documents/documents.port';
import { assertIndexes } from '../../../infrastructure/documents/indexes';
import { TenantScopedRepository } from '../../../infrastructure/documents/tenant-scope';
import { sessionOf } from '../../../infrastructure/documents/transaction';
import { USER_REQUIRED_INDEXES } from '../constants/user.indexes';
import { User, UserDocument } from '../schemas/user.schema';
import { PersonalDataCipher, type PersonalData } from './personal-data.cipher';
import type { ReadModelUser } from '../interfaces/user-read-model.interface';
import type { KeysetPosition } from '../../../kernel/pagination';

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
 * soft-deleted rows (`deletedAt: null`). What identifies the person is
 * encrypted on the way in and readable on the way out (PersonalDataCipher).
 */
@Injectable()
export class UserRepository
  extends TenantScopedRepository<User>
  implements OnModuleInit
{
  constructor(
    @InjectModel(User.name) model: Model<User>,
    private readonly personal: PersonalDataCipher,
  ) {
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

  async create(
    tenantId: TenantId,
    data: Partial<User> & { email: string },
    tx?: DocumentsTransaction,
  ): Promise<UserDocument> {
    // Made here: the person's key is bound to it.
    const _id = new Types.ObjectId();
    const { name, email, age, ...rest } = data;
    const user = await this.insert(
      tenantId,
      {
        ...rest,
        _id,
        email: await this.personal.emailTag(tenantId, email),
        personal: await this.personal.seal(tenantId, _id.toString(), {
          name: name?.trim(),
          email,
          age,
        }),
      } as Partial<User>,
      tx,
    );
    return this.opened(tenantId, user);
  }

  /**
   * Sets the given fields. `endSessions` also bumps tokenVersion, which
   * ends every access and refresh token issued before the change.
   */
  async update(
    tenantId: TenantId,
    id: string,
    data: Partial<User>,
    tx?: DocumentsTransaction,
    options: { endSessions?: boolean } = {},
  ): Promise<UserDocument | null> {
    const update = await this.sealedUpdate(tenantId, id, data, tx);
    if (options.endSessions) update.$inc = { tokenVersion: 1 };
    return this.opened(
      tenantId,
      await this.findOneAndUpdate(tenantId, { _id: id, ...LIVE }, update, {
        session: sessionOf(tx),
      }).exec(),
    );
  }

  /**
   * The update that writes `data`, what identifies the person encrypted. A
   * record from before that was done is encrypted whole the first time.
   */
  private async sealedUpdate(
    tenantId: TenantId,
    id: string,
    data: Partial<User>,
    tx?: DocumentsTransaction,
  ): Promise<Record<string, unknown>> {
    const { name, email, age, ...rest } = data;
    if (name === undefined && email === undefined && age === undefined) {
      return { $set: rest };
    }
    const current = await this.findOne(tenantId, { _id: id, ...LIVE })
      .select({ name: 1, email: 1, age: 1, 'personal.key': 1 })
      .session(sessionOf(tx) ?? null)
      .lean<Pick<User, 'name' | 'email' | 'age' | 'personal'>>()
      .exec();
    if (!current) return { $set: rest };
    const change: PersonalData = { name: name?.trim(), email, age };
    const key = current.personal?.key;
    if (!key) {
      change.name ??= current.name;
      change.email ??= current.email;
      change.age ??= current.age;
    }
    const sealed = await this.personal.seal(tenantId, id, change, key);
    return {
      $set: {
        ...rest,
        ...Object.fromEntries(
          Object.entries(sealed).map(([field, value]) => [
            `personal.${field}`,
            value,
          ]),
        ),
        ...(change.email !== undefined && {
          email: await this.personal.emailTag(tenantId, change.email),
        }),
      },
      ...(!key && { $unset: { name: '', age: '' } }),
    };
  }

  /** The user with readable values, as every caller expects it. */
  private async opened<T extends UserDocument | null>(
    tenantId: TenantId,
    user: T,
  ): Promise<T> {
    const sealed = user?.personal;
    if (!user || !sealed) return user;
    const { name, email, age } = await this.personal.open(
      tenantId,
      user._id.toString(),
      sealed,
      (to) =>
        this.updateOne(
          tenantId,
          { _id: user._id, 'personal.key': sealed.key },
          { $set: { 'personal.key': to } },
          { timestamps: false },
        ).exec(),
    );
    user.set({ name, email, age });
    return user;
  }

  private allOpened(
    tenantId: TenantId,
    users: UserDocument[],
  ): Promise<UserDocument[]> {
    return Promise.all(users.map((user) => this.opened(tenantId, user)));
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
    // Matched, not modified: two writes in one millisecond change nothing.
    return result.matchedCount;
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

  /** Soft delete: sets deletedAt; the document stays for audit. */
  async delete(
    tenantId: TenantId,
    id: string,
    tx?: DocumentsTransaction,
  ): Promise<UserDocument | null> {
    return this.opened(
      tenantId,
      await this.findOneAndUpdate(
        tenantId,
        { _id: id, ...LIVE },
        { deletedAt: new Date() },
        { session: sessionOf(tx) },
      ).exec(),
    );
  }

  /** Ids of up to `limit` users deleted before `before` whose personal data is still there. */
  async idsToErase(
    tenantId: TenantId,
    before: Date,
    limit: number,
  ): Promise<string[]> {
    const rows = await this.find(tenantId, {
      deletedAt: { $lt: before },
      anonymizedAt: null,
    })
      .select('_id')
      .limit(limit)
      .lean()
      .exec();
    return rows.map((row) => String(row._id));
  }

  /** What a read model outside this unit is rebuilt from; null for no such user. */
  async readModelUser(
    tenantId: TenantId,
    id: string,
  ): Promise<ReadModelUser | null> {
    const row = await this.findOne(tenantId, { _id: id })
      .select({ invitedBy: 1, deletedAt: 1 })
      .lean<Pick<User, 'invitedBy' | 'deletedAt'>>()
      .exec();
    return (
      row && { userId: id, invitedBy: row.invitedBy, deleted: !!row.deletedAt }
    );
  }

  /** Whether the tenant has this user, live or deleted; null when it never did. */
  async lifecycle(
    tenantId: TenantId,
    id: string,
    tx?: DocumentsTransaction,
  ): Promise<'live' | 'deleted' | null> {
    const row = await this.findOne(tenantId, { _id: id })
      .select({ deletedAt: 1 })
      .session(sessionOf(tx) ?? null)
      .lean<Pick<User, 'deletedAt'>>()
      .exec();
    if (!row) return null;
    return row.deletedAt ? 'deleted' : 'live';
  }

  /**
   * Removes the personal data of one deleted user. The document stays, with
   * its id, tenant, roles and timestamps, so the audit trail and references
   * to the id still resolve; what identifies the person goes: email (made
   * unique per id, as the live-email index needs no slot for it), name, age
   * and the create request's key, and the credentials an unmigrated document
   * may still hold. Changes nothing for a live user or one already done.
   */
  async anonymize(
    tenantId: TenantId,
    id: string,
    tx: DocumentsTransaction,
  ): Promise<void> {
    await this.updateOne(
      tenantId,
      { _id: id, deletedAt: { $ne: null }, anonymizedAt: null },
      {
        $set: {
          email: `deleted-${id}@anonymized.invalid`,
          name: 'Deleted user',
          anonymizedAt: new Date(),
        },
        $unset: {
          // The key goes, so a copy of the rest stays unreadable.
          personal: '',
          passwordHash: '',
          age: '',
          provider: '',
          providerId: '',
          idempotencyKey: '',
          idempotencyRequester: '',
        },
      },
      // The credential fields are no longer in the schema.
      { strict: false, session: sessionOf(tx) },
    ).exec();
  }

  /** Ids after `after`, in id order, deleted users included (a rebuild purges them). */
  async idsAfter(
    tenantId: TenantId,
    after: string | undefined,
    limit: number,
  ): Promise<string[]> {
    const rows = await this.find(tenantId, after ? { _id: { $gt: after } } : {})
      .select('_id')
      .sort({ _id: 1 })
      .limit(limit)
      .lean()
      .exec();
    return rows.map((row) => String(row._id));
  }

  async findByIds(tenantId: TenantId, ids: string[]): Promise<UserDocument[]> {
    if (!ids.length) return [];
    return this.allOpened(
      tenantId,
      await this.find(tenantId, { _id: { $in: ids }, ...LIVE }).exec(),
    );
  }

  async incrementLoginCount(tenantId: TenantId, id: string): Promise<void> {
    await this.updateOne(
      tenantId,
      { _id: id, ...LIVE },
      { $inc: { loginCount: 1 } },
    ).exec();
  }

  /**
   * Keyset page by _id, newest first: the rows after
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
    const data = await this.allOpened(
      tenantId,
      hasMore ? rows.slice(0, limit) : rows,
    );
    const served = (position?.served ?? 0) + data.length;
    const total = hasMore
      ? await this.countDocuments(tenantId, LIVE).exec()
      : served;
    const next = hasMore
      ? { after: data[data.length - 1]._id.toString(), served }
      : null;
    return { data, total, next };
  }

  async findById(
    tenantId: TenantId,
    id: string,
    tx?: DocumentsTransaction,
  ): Promise<UserDocument | null> {
    return this.opened(
      tenantId,
      await this.findOne(tenantId, { _id: id, ...LIVE })
        .session(sessionOf(tx) ?? null)
        .exec(),
    );
  }

  /** The live user a create request with this key already made, if any. */
  async findByIdempotencyKey(
    tenantId: TenantId,
    requester: string,
    key: string,
  ): Promise<UserDocument | null> {
    return this.opened(
      tenantId,
      await this.findOne(tenantId, {
        idempotencyRequester: requester,
        idempotencyKey: key,
        ...LIVE,
      }).exec(),
    );
  }

  async findByEmail(
    tenantId: TenantId,
    email: string,
  ): Promise<UserDocument | null> {
    // The plain address too: a record from before emails were encrypted.
    const either = [await this.personal.emailTag(tenantId, email), email];
    return this.opened(
      tenantId,
      await this.findOne(tenantId, {
        email: { $in: either },
        ...LIVE,
      }).exec(),
    );
  }
}
