import type { TenantId } from '../../../kernel/keyspace';
import type { PointsEvent } from '../domain/points-events';

/** Whose ledger, who writes in it, and what makes a retry safe. */
export interface IPointsCommand {
  tenantId: TenantId;
  userId: string;
  actorId: string;
  /** Empty: every call is a request of its own. */
  idempotencyKey?: string;
  note?: string;
}

/** An entry as it is shown: the event, and what it means in its ledger. */
export interface IPointsEntry {
  event: PointsEvent;
  /** After it. */
  balance: number;
  /** Null: it had one, and it cannot be read any more. */
  note: string | null;
  undoneBy?: number;
  actorId: string;
}

export interface IPointsEntryPage {
  entries: IPointsEntry[];
  /** Entries before this number are left; undefined: none. */
  before?: number;
}
