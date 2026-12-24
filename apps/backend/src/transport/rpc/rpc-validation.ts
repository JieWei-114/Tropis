import {
  hasOption,
  ScalarType,
  type DescField,
  type DescMessage,
  type Message,
} from '@bufbuild/protobuf';
import {
  createValidator,
  type Validator,
  type Violation,
} from '@bufbuild/protovalidate';
import type { FieldViolation } from '@tropis/contracts-errors';
import { field as fieldRules } from '../../gen/buf/validate/validate_pb';

/**
 * The rules of a request are part of its contract (`buf.validate` options in
 * proto/), so a client in any language reads the same ones the server checks.
 * A rule that needs this server's data (does the topic exist?) is the
 * handler's.
 */
const validator: Validator = createValidator();

/**
 * The rules a request breaks, each on the proto name of its field
 * (`page_token`, not `pageToken`) as AIP-193 BadRequest expects.
 */
export function rpcFieldViolations(
  schema: DescMessage,
  message: Message,
): FieldViolation[] {
  const result = validator.validate(schema, message);
  if (result.kind === 'valid') return [];
  // A rule that cannot be evaluated is our bug, not the caller's.
  if (result.kind === 'error') throw result.error;
  return result.violations.map(toFieldViolation);
}

function toFieldViolation(violation: Violation): FieldViolation {
  let field = '';
  for (const step of violation.field) {
    if (step.kind === 'field' || step.kind === 'oneof') {
      field += (field && '.') + step.name;
    } else if (step.kind === 'list_sub') {
      field += `.${step.index}`;
    } else if (step.kind === 'map_sub') {
      field += `.${String(step.key)}`;
    }
  }
  return { field, description: `${field} ${violation.message}`.trim() };
}

/**
 * Fields of a request that take any value a caller sends: text, bytes,
 * numbers and lists with no rule. A bool cannot be wrong, and a message
 * (FieldMask) is the handler's to read. The server refuses to start while a
 * served request has one (rpc-handler-index.ts).
 */
export function fieldsWithoutRules(schema: DescMessage): string[] {
  return schema.fields
    .filter((f) => takesAnyValue(f) && !hasOption(f, fieldRules))
    .map((f) => f.name);
}

function takesAnyValue(field: DescField): boolean {
  if (field.fieldKind === 'list' || field.fieldKind === 'map') return true;
  return field.fieldKind === 'scalar' && field.scalar !== ScalarType.BOOL;
}
