import { SetMetadata } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';

export const AUTHORIZE_KEY = 'tropis:authorize';

/**
 * Whose record a call touches, for the resources one user owns: the caller's
 * own (`caller`), or the user named by a request field — an RPC message
 * field, or a route parameter on HTTP.
 */
export type ResourceOwner = 'caller' | { field: string };

/** An action on a resource, as the policy engine decides it. */
export interface Permission {
  /** Chosen by the module that owns the resource, e.g. `user`, `analytics`. */
  resource: string;
  action: string;
  /** Left out for a resource no single user owns; the policy refuses an owned one without it. */
  owner?: ResourceOwner;
}

/**
 * Requires the policy to allow the caller `action` on `resource` before the
 * handler runs: the HTTP AuthorizeGuard and the RPC authorization
 * interceptor both read it, so one decorator guards both transports. Every
 * handler declares this or @Public(); one with neither stops the boot
 * (HttpAccessCheck, RpcHandlerIndex).
 */
export const Authorize = (
  resource: string,
  action: string,
  owner?: ResourceOwner,
): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHORIZE_KEY, {
    resource,
    action,
    ...(owner && { owner }),
  } satisfies Permission);

/** The permission on a handler, falling back to its class. */
export function permissionOf(
  reflector: Reflector,
  handler: object,
  owner: object,
): Permission | undefined {
  return reflector.getAllAndOverride<Permission | undefined>(AUTHORIZE_KEY, [
    handler as () => void,
    owner as () => void,
  ]);
}

/** The owner's user id in this call; undefined when the request names none. */
export function ownerId(
  { owner }: Permission,
  callerId: string,
  request: unknown,
): string | undefined {
  if (!owner) return undefined;
  if (owner === 'caller') return callerId;
  const value = (request as Record<string, unknown> | undefined)?.[owner.field];
  return typeof value === 'string' && value ? value : undefined;
}
