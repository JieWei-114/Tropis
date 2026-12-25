import { applyDecorators, SetMetadata } from '@nestjs/common';

export const AUDITED_KEY = 'audited';
export const AUDIT_TARGET_KEY = 'audited:target';

/**
 * Marks a mutating handler (HTTP route or RPC method) for audit logging: each
 * call, whether it succeeds or fails, becomes an entry of the audit trail.
 *
 * `target` names what holds the id of the record the call acts on: a field of
 * the RPC request (its TypeScript name; the server refuses to start when the
 * request has no such field) or a route parameter on HTTP. An id only, never
 * a field with an email or a name. A handler that learns the id later, such as
 * one that creates the record, says it with describeAudit().
 *
 * @example
 *   @Audited('user.update', { target: 'id' })
 *   async updateUser(req: UpdateUserRequest) { ... }
 */
export const Audited = (
  action: string,
  options: { target?: string } = {},
): MethodDecorator & ClassDecorator =>
  applyDecorators(
    SetMetadata(AUDITED_KEY, action),
    SetMetadata(AUDIT_TARGET_KEY, options.target),
  );
