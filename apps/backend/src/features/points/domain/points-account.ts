import { AppError } from '../../../kernel/errors';
import {
  POINTS_BALANCE_MAX,
  POINTS_PER_ENTRY_MAX,
} from '../constants/points.constants';
import {
  changeOf,
  type PointsEvent,
  type PointsEventBody,
} from './points-events';

/**
 * A person's points at one moment. Never stored as the truth: it is what the
 * events up to `seq` add up to, and a snapshot is only that sum kept.
 */
export interface PointsAccount {
  /** Entries so far; the next is `seq + 1`. */
  seq: number;
  balance: number;
  /** Time of the last entry. */
  at?: Date;
  /** Which entry undid which. */
  reversals: { entry: number; by: number }[];
}

/**
 * Raise it when PointsAccount or `apply` changes: snapshots of another
 * version are passed over, and the events give the answer again.
 */
export const POINTS_STATE_VERSION = 1;

export const EMPTY_ACCOUNT: PointsAccount = {
  seq: 0,
  balance: 0,
  reversals: [],
};

/**
 * What an account is after an event. No rule is checked: it happened, and a
 * rule made since must not make history unreadable.
 */
export function apply(
  account: PointsAccount,
  event: PointsEvent,
): PointsAccount {
  if (event.seq !== account.seq + 1) {
    throw new Error(
      `Points event ${event.seq} does not follow ${account.seq}: the ledger has a gap`,
    );
  }
  return {
    seq: event.seq,
    balance: account.balance + changeOf(event),
    at: event.at,
    reversals:
      event.type === 'reversed'
        ? [...account.reversals, { entry: event.entry, by: event.seq }]
        : account.reversals,
  };
}

const refuse = (detail: string) =>
  new AppError('FAILED_PRECONDITION', { detail });

/** The rules, checked against the account as it is before an entry is made. */
export function assertAllowed(
  account: PointsAccount,
  event: PointsEventBody,
): void {
  const balance = account.balance + changeOf(event);
  if (balance < 0) {
    throw refuse(
      event.type === 'reversed'
        ? `These points were already spent: the balance is ${account.balance}`
        : `Not enough points: the balance is ${account.balance}`,
    );
  }
  if (balance > POINTS_BALANCE_MAX) {
    throw refuse(`A balance is at most ${POINTS_BALANCE_MAX}`);
  }
  if (Math.abs(event.points) > POINTS_PER_ENTRY_MAX) {
    throw refuse(`An entry is at most ${POINTS_PER_ENTRY_MAX} points`);
  }
}

/** The event that undoes `entry`. */
export function reversalOf(
  account: PointsAccount,
  entry: PointsEvent,
): PointsEventBody {
  if (entry.type === 'reversed') {
    throw refuse('An undo cannot be undone: make a new entry');
  }
  if (account.reversals.some((r) => r.entry === entry.seq)) {
    throw refuse('This entry was already undone');
  }
  // Not -0 for an entry of nothing: there is none, points are positive.
  return { type: 'reversed', points: -changeOf(entry), entry: entry.seq };
}
