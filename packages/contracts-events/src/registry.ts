import {
  fromJson,
  getOption,
  hasOption,
  toJson,
  type DescMessage,
  type JsonObject,
  type JsonValue,
} from '@bufbuild/protobuf';
import { AnalyticsEventRecordedSchema } from './gen/events/v1/analytics_pb';
import { AuditEntryRecordedSchema } from './gen/events/v1/audit_pb';
import { event as EVENT_OPTION } from './gen/events/v1/options_pb';
import { TenantSuspendedSchema } from './gen/events/v1/tenant_pb';
import { TrackingBatchReceivedSchema } from './gen/events/v1/tracking_pb';
import {
  UserCreatedSchema,
  UserDeletedSchema,
  UserErasedSchema,
  UserUpdatedSchema,
} from './gen/events/v1/user_pb';
import { EVENT_TYPES } from './event-types';

/** One event of the bus: its type, its topic and the message its data is. */
export interface EventContract {
  readonly type: string;
  readonly topic: string;
  readonly schema: DescMessage;
}

/**
 * Every event with a contract, read from the `(tropis.events.v1.event)`
 * option on its message (proto/events/v1). A message added there is listed
 * here, and nowhere else.
 */
const SCHEMAS: readonly DescMessage[] = [
  UserCreatedSchema,
  UserUpdatedSchema,
  UserDeletedSchema,
  UserErasedSchema,
  AnalyticsEventRecordedSchema,
  TrackingBatchReceivedSchema,
  AuditEntryRecordedSchema,
  TenantSuspendedSchema,
];

function contractOf(schema: DescMessage): EventContract {
  if (!hasOption(schema, EVENT_OPTION)) {
    throw new Error(
      `${schema.typeName} has no (tropis.events.v1.event) option`,
    );
  }
  const { type, topic } = getOption(schema, EVENT_OPTION);
  if (!type || !topic) {
    throw new Error(
      `${schema.typeName}: its event option needs a type and a topic`,
    );
  }
  return { type, topic, schema };
}

const CONTRACTS: ReadonlyMap<string, EventContract> = new Map(
  SCHEMAS.map((schema) => {
    const contract = contractOf(schema);
    return [contract.type, contract] as const;
  }),
);

// EVENT_TYPES keeps literal types for callers; the proto is the source, so a
// type named there and not here (or spelled differently) fails at load.
for (const type of CONTRACTS.keys()) {
  if (!(Object.values(EVENT_TYPES) as string[]).includes(type)) {
    throw new Error(
      `Event type ${type} (proto/events/v1) is missing from EVENT_TYPES`,
    );
  }
}

/** The contract of `type`, or undefined for an event without one. */
export function contractFor(type: string): EventContract | undefined {
  return CONTRACTS.get(type);
}

/** Every contract, for tests and tooling. */
export function listEventContracts(): EventContract[] {
  return [...CONTRACTS.values()];
}

/** The topic of `type`, from its proto option. */
export function topicOf(type: string): string {
  const contract = CONTRACTS.get(type);
  if (!contract) throw new Error(`No event contract for ${type}`);
  return contract.topic;
}

/** Data that does not match its event's message; the cause says where. */
export class EventDataError extends Error {
  constructor(
    readonly eventType: string,
    cause: unknown,
  ) {
    super(
      `${eventType}: data does not match its contract: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    );
    this.name = 'EventDataError';
  }
}

/**
 * The JSON a publisher puts on the wire for `type`: `data` read as the
 * event's message, strictly (an unknown field or a wrong type is an
 * EventDataError), and written back as protojson with every implicit field
 * (an empty string, a 0, an empty list), so it is the JSON the publisher
 * sent before the contract existed and consumers that read fields directly
 * keep working. Unset `optional` fields stay absent, as `undefined` did.
 *
 * `data` goes through JSON first: it is what the wire carries, and it drops
 * `undefined` the way JSON.stringify always has.
 *
 * An event without a contract (MESSAGE_PUBLISHED, a test topic) passes
 * through unchanged.
 */
export function encodeEventData(type: string, data: unknown): JsonValue {
  const contract = CONTRACTS.get(type);
  const json = toWireJson(data);
  if (!contract) return json;
  try {
    const message = fromJson(contract.schema, json);
    return toJson(contract.schema, message, { alwaysEmitImplicit: true });
  } catch (err) {
    throw new EventDataError(type, err);
  }
}

/**
 * The data a consumer handles for `type`: checked against the event's
 * message, tolerating fields it does not know yet (a newer publisher's
 * additions), and handed over as it came. Not re-written with defaults: a
 * field absent from an older message stays absent, so a consumer's fallback
 * for it (the envelope subject for a missing userId, no tenant check for a
 * missing tenantId) still applies. A wrong type is an EventDataError: no
 * retry can handle the message, so it goes to the dead-letter topic.
 */
export function decodeEventData(type: string, data: unknown): JsonValue {
  const contract = CONTRACTS.get(type);
  const json = toWireJson(data);
  if (!contract) return json;
  try {
    fromJson(contract.schema, json, { ignoreUnknownFields: true });
    return json;
  } catch (err) {
    throw new EventDataError(type, err);
  }
}

function toWireJson(data: unknown): JsonValue {
  if (data === undefined) return null;
  return JSON.parse(JSON.stringify(data)) as JsonValue;
}

export type { JsonObject };
