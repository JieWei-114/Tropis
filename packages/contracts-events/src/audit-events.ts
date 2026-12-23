import type { AuditEntryRecorded } from './gen/events/v1/audit_pb';

/** The data of `audit.entry.recorded` (proto/events/v1/audit.proto) as the wire has it. */
export type AuditEntryRecordedData = Omit<
  AuditEntryRecorded,
  '$typeName' | '$unknown'
>;
