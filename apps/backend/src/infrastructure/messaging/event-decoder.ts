import {
  canonicalEventType,
  decodeEventData,
  EventDataError,
  type EventEnvelope,
} from '@tropis/contracts-events';
import { isTenantId, type TenantId } from '../../kernel/keyspace';
import { PoisonMessageError } from './messaging.port';

/** One received event, decoded and bound to its tenant. */
export interface ConsumedEvent<T, Tenant extends TenantId | null = TenantId> {
  /** The message body, decoded from JSON. */
  data: T;
  envelope: EventEnvelope;
  /** The envelope's tenant; null for a platform event, which has none. */
  tenantId: Tenant;
  /** The subscription it came on: a handler of several tells them apart. */
  subscription: string;
  /** Aborts when the attempt is abandoned at the handler timeout. */
  signal?: AbortSignal;
}

/** The event names another tenant in its data than in its envelope. */
export const TENANT_MISMATCH = Symbol('TENANT_MISMATCH');

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !Buffer.isBuffer(value)
  );
}

/**
 * Reads an envelope as its event's contract (proto/events/v1). What no retry
 * can fix is poison, dead-lettered at once: a body that is not a JSON object,
 * data of the wrong shape, no tenant (unless `platform` events are taken).
 * Fields a newer publisher added are let through, and an event without a
 * contract is handed over as it came.
 */
export function decodeEvent(
  envelope: EventEnvelope,
  options: { platform?: boolean } = {},
):
  | { data: Record<string, unknown>; tenantId: TenantId | null }
  | typeof TENANT_MISMATCH {
  if (!isRecord(envelope.data)) {
    throw new PoisonMessageError(
      `Message ${envelope.id} body is not a JSON object`,
    );
  }
  let data: Record<string, unknown>;
  try {
    data = decodeEventData(
      canonicalEventType(envelope.type),
      envelope.data,
    ) as Record<string, unknown>;
  } catch (err) {
    if (!(err instanceof EventDataError)) throw err;
    throw new PoisonMessageError(`Message ${envelope.id}: ${err.message}`, {
      cause: err,
    });
  }
  const tenantId = envelope.tenantid;
  if (options.platform && !tenantId) return { data, tenantId: null };
  if (!isTenantId(tenantId)) {
    throw new PoisonMessageError(
      `Message ${envelope.id} carries no valid tenant`,
    );
  }
  if (typeof data.tenantId === 'string' && data.tenantId !== tenantId) {
    return TENANT_MISMATCH;
  }
  return { data, tenantId };
}
