import { POINTS_BALANCE_MAX } from '../constants/points.constants';
import {
  apply,
  assertAllowed,
  EMPTY_ACCOUNT,
  reversalOf,
} from '../domain/points-account';
import {
  POINTS_EVENT_VERSION,
  upcast,
  type PointsEvent,
  type PointsEventBody,
} from '../domain/points-events';

const at = new Date('2026-01-01T00:00:00Z');
const granted = (seq: number, points: number): PointsEvent => ({
  type: 'granted',
  points,
  reason: 'reward',
  seq,
  at,
});
const spend = (points: number): PointsEventBody => ({
  type: 'spent',
  points,
  reason: 'purchase',
});

describe('points account', () => {
  it('goes no lower than nothing and no higher than the limit', () => {
    const account = apply(EMPTY_ACCOUNT, granted(1, 100));
    expect(() => assertAllowed(account, spend(100))).not.toThrow();
    expect(() => assertAllowed(account, spend(101))).toThrow();
    expect(() =>
      assertAllowed({ ...account, balance: POINTS_BALANCE_MAX }, granted(2, 1)),
    ).toThrow();
  });

  it('takes a grant back only while the points are there, and an undo never', () => {
    const grant = granted(1, 100);
    const account = apply(EMPTY_ACCOUNT, grant);
    const undo = reversalOf(account, grant);
    expect(undo).toEqual({ type: 'reversed', points: -100, entry: 1 });
    const spent = apply(account, { ...spend(1), seq: 2, at });
    expect(() => assertAllowed(spent, undo)).toThrow();
    expect(() => reversalOf(account, { ...undo, seq: 2, at })).toThrow();
  });

  // Added up over a missing entry, a balance would be wrong and look right.
  it('refuses to add up a ledger with a gap', () => {
    expect(() => apply(EMPTY_ACCOUNT, granted(2, 1))).toThrow(/gap/);
  });

  it('refuses an event of a newer release instead of guessing', () => {
    expect(() =>
      upcast({
        seq: 1,
        at,
        type: 'granted',
        version: POINTS_EVENT_VERSION + 1,
        data: { points: 1 },
      }),
    ).toThrow(/newer/);
  });
});
