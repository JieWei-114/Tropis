import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  MEMBER_DIRECTORY,
  type MemberDirectory,
} from '../../../kernel/auth/member-directory.port';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import type { DataCipher } from '../../../infrastructure/crypto/data-keys.port';
import { POINTS_SNAPSHOT_EVERY } from '../constants/points.constants';
import {
  apply,
  assertAllowed,
  EMPTY_ACCOUNT,
  reversalOf,
  type PointsAccount,
} from '../domain/points-account';
import {
  changeOf,
  POINTS_EVENT_VERSION,
  upcast,
  type PointsEventBody,
  type PointsReason,
} from '../domain/points-events';
import type {
  IPointsCommand,
  IPointsEntry,
  IPointsEntryPage,
} from '../interfaces/points.interface';
import { PointsEventsRepository } from '../repositories/points-events.repository';
import { PointsSnapshotsRepository } from '../repositories/points-snapshots.repository';
import type { PointsEventDoc } from '../schemas/points.schema';
import { PointsNotesService } from './points-notes.service';

/** Times an entry is tried again when others write to the same ledger. */
const APPEND_ATTEMPTS = 5;

const noteAt = (seq: number) => `note/${seq}`;

/**
 * The points ledger, event-sourced: what is stored is what happened, and a
 * balance is computed from it. That fits a ledger because its questions are
 * about the past ("what did they have on Monday, and why"), which a row
 * holding only the balance cannot answer. It costs what is here: snapshots,
 * upcasting, and encryption for what must be forgettable. State nobody asks
 * the history of is better off as a row.
 */
@Injectable()
export class PointsLedgerService {
  private readonly logger = createLogger('points');

  constructor(
    private readonly events: PointsEventsRepository,
    private readonly snapshots: PointsSnapshotsRepository,
    private readonly notes: PointsNotesService,
    @Inject(MEMBER_DIRECTORY) private readonly members: MemberDirectory,
  ) {}

  /** The account now, or as it was at `at`. */
  async account(
    tenantId: TenantId,
    userId: string,
    at?: Date,
  ): Promise<PointsAccount> {
    if (!at) return this.replay(tenantId, userId);
    const seq = await this.events.lastSeqAt(tenantId, userId, at);
    return this.replay(tenantId, userId, seq);
  }

  /** Entries before number `before` (all when absent), newest first. */
  async entries(
    tenantId: TenantId,
    userId: string,
    limit: number,
    before?: number,
  ): Promise<IPointsEntryPage> {
    const now = await this.replay(tenantId, userId);
    const last = Math.min(now.seq, (before ?? Infinity) - 1);
    if (last < 1) return { entries: [] };
    const first = Math.max(1, last - limit + 1);
    const [start, docs] = await Promise.all([
      this.replay(tenantId, userId, first - 1),
      this.events.range(tenantId, userId, first, last),
    ]);
    const cipher = docs.some((d) => d.sealedNote)
      ? await this.notes.toRead(tenantId, userId)
      : null;
    let account = start;
    const entries = docs.map((doc) => {
      account = apply(account, upcast(doc));
      return toEntry(doc, account, cipher, now);
    });
    return {
      entries: entries.reverse(),
      ...(first > 1 && { before: first }),
    };
  }

  grant(
    command: IPointsCommand,
    points: number,
    reason: PointsReason,
  ): Promise<IPointsEntry> {
    const body = { type: 'granted', points, reason } as const;
    return this.append(command, body, () => body);
  }

  spend(
    command: IPointsCommand,
    points: number,
    reason: PointsReason,
  ): Promise<IPointsEntry> {
    const body = { type: 'spent', points, reason } as const;
    return this.append(command, body, () => body);
  }

  /** Takes entry `seq` back by an opposite one. */
  reverse(command: IPointsCommand, seq: number): Promise<IPointsEntry> {
    const { tenantId, userId } = command;
    const request = { type: 'reversed', entry: seq };
    return this.append(command, request, async (account) => {
      const [entry] = await this.events.range(tenantId, userId, seq, seq);
      if (!entry) throw new AppError('NOT_FOUND', { detail: 'No such entry' });
      return reversalOf(account, upcast(entry));
    });
  }

  /**
   * Reads the account, decides, and writes the next number. When somebody
   * wrote that number first, what was decided on is out of date, so it is
   * decided again: no lock, and two spends can never both take the last points.
   */
  private async append(
    command: IPointsCommand,
    /** What was asked for, as the entry records it. */
    request: Partial<Record<string, unknown>>,
    decide: (
      account: PointsAccount,
    ) => PointsEventBody | Promise<PointsEventBody>,
  ): Promise<IPointsEntry> {
    const { tenantId, userId, actorId, note } = command;
    const requestId = command.idempotencyKey || randomUUID();
    if (!(await this.members.findMember(tenantId, userId))) {
      throw new AppError('NOT_FOUND', { detail: 'No such person' });
    }
    for (let attempt = 1; attempt <= APPEND_ATTEMPTS; attempt++) {
      const made = await this.events.findByRequest(tenantId, userId, requestId);
      if (made) {
        if (!sameRequest(made, request)) {
          throw new AppError('CONFLICT', {
            detail: 'This idempotency key was used for another entry',
          });
        }
        return this.entry(tenantId, made);
      }

      const before = await this.replay(tenantId, userId);
      const body = await decide(before);
      assertAllowed(before, body);

      const seq = before.seq + 1;
      // Never before the last one, or "what was it at" had two answers.
      const at = new Date(Math.max(Date.now(), before.at?.getTime() ?? 0));
      const cipher = note ? await this.notes.toWrite(tenantId, userId) : null;
      const { type, ...data } = body;
      const doc = {
        userId,
        seq,
        at,
        type,
        version: POINTS_EVENT_VERSION,
        data,
        ...(cipher && note && { sealedNote: cipher.seal(noteAt(seq), note) }),
        actorId,
        requestId,
      };
      if (!(await this.events.append(tenantId, doc))) continue;

      const after = apply(before, { ...body, seq, at });
      this.logger.info('entry-made', 'Points entry made', {
        'tenant.id': tenantId,
        'user.id': userId,
        'points.entry': seq,
        'points.type': type,
        'points.change': changeOf(body),
        'points.balance': after.balance,
        'points.actor': actorId,
      });
      if (seq % POINTS_SNAPSHOT_EVERY === 0) {
        await this.snapshot(tenantId, userId, after);
      }
      return toEntry({ ...doc, tenantId }, after, cipher, after);
    }
    throw new AppError('CONFLICT', {
      detail: 'Others are writing to this ledger; try again',
    });
  }

  /** One entry as the list shows it. */
  private async entry(
    tenantId: TenantId,
    doc: PointsEventDoc,
  ): Promise<IPointsEntry> {
    const { entries } = await this.entries(
      tenantId,
      doc.userId,
      1,
      doc.seq + 1,
    );
    return entries[0];
  }

  /** What the entries up to `upTo` add up to: a snapshot, then the rest. */
  private async replay(
    tenantId: TenantId,
    userId: string,
    upTo?: number,
  ): Promise<PointsAccount> {
    if (upTo === 0) return EMPTY_ACCOUNT;
    const start =
      (await this.snapshots.latest(tenantId, userId, upTo)) ?? EMPTY_ACCOUNT;
    const rest = await this.events.range(tenantId, userId, start.seq + 1, upTo);
    return rest.map(upcast).reduce(apply, start);
  }

  private async snapshot(
    tenantId: TenantId,
    userId: string,
    account: PointsAccount,
  ): Promise<void> {
    try {
      await this.snapshots.save(tenantId, userId, account);
    } catch (err) {
      // Only makes the next reads longer; the entry is written.
      this.logger.warn(
        'snapshot-not-saved',
        'Points snapshot not saved',
        {
          'tenant.id': tenantId,
          'user.id': userId,
          'points.entry': account.seq,
        },
        err,
      );
    }
  }
}

/** Whether `made` is what `request` asks for, and not another use of its key. */
function sameRequest(
  made: PointsEventDoc,
  request: Partial<Record<string, unknown>>,
): boolean {
  const stored: Record<string, unknown> = { ...upcast(made) };
  return Object.entries(request).every(([k, v]) => stored[k] === v);
}

function toEntry(
  doc: PointsEventDoc,
  after: PointsAccount,
  cipher: DataCipher | null,
  now: PointsAccount,
): IPointsEntry {
  return {
    event: upcast(doc),
    balance: after.balance,
    note: doc.sealedNote
      ? (cipher?.open(noteAt(doc.seq), doc.sealedNote) ?? null)
      : '',
    undoneBy: now.reversals.find((r) => r.entry === doc.seq)?.by,
    actorId: doc.actorId,
  };
}
