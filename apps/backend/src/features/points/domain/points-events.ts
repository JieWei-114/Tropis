/**
 * What can happen to a person's points. An event is a fact: it is written
 * once and never changed, so when the format changes, the old ones stay as
 * they are and are lifted to the current format as they are read (upcast).
 * Everything past `upcast` knows the current format only.
 */
export const POINTS_REASONS = [
  'reward',
  'purchase',
  'correction',
  'other',
] as const;
export type PointsReason = (typeof POINTS_REASONS)[number];

export type PointsEventBody =
  | { type: 'granted'; points: number; reason: PointsReason }
  | { type: 'spent'; points: number; reason: PointsReason }
  /** Undoes entry `entry` by its opposite; `points` is signed. */
  | { type: 'reversed'; points: number; entry: number };

/** An event of the current format, with its place in the person's ledger. */
export type PointsEvent = PointsEventBody & { seq: number; at: Date };

/** The format new events are written in. */
export const POINTS_EVENT_VERSION = 2;

/** An event as it was stored, in whichever format was current then. */
export interface StoredPointsEvent {
  seq: number;
  at: Date;
  type: string;
  version: number;
  data: Record<string, unknown>;
}

type Data = Record<string, unknown>;

/** From version n to n + 1, one step at a time: `UPCASTERS[n]`. */
const UPCASTERS: Record<number, (type: string, data: Data) => Data> = {
  // Version 1 did not say why points were given or spent.
  1: (type, data) =>
    type === 'reversed' ? data : { ...data, reason: 'other' },
};

export function upcast(stored: StoredPointsEvent): PointsEvent {
  const { seq, at, type, version } = stored;
  let { data } = stored;
  if (version > POINTS_EVENT_VERSION) {
    // Written by a newer release (a rollback): a guess would be a wrong
    // balance, so nothing is answered for this person until it is back.
    throw new Error(
      `Points event ${seq} has version ${version}, newer than ${POINTS_EVENT_VERSION}`,
    );
  }
  for (let v = version; v < POINTS_EVENT_VERSION; v++) {
    data = UPCASTERS[v](type, data);
  }
  return { ...data, type, seq, at } as PointsEvent;
}

/** By how much an event changes the balance. */
export const changeOf = (event: PointsEventBody): number =>
  event.type === 'spent' ? -event.points : event.points;
