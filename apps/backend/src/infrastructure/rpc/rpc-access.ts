import type { Permission } from '../../common/authz/authorize.decorator';

/**
 * Who may call one RPC method, decided once at startup (RpcServer) and
 * enforced by the authorization interceptor:
 *
 * - `public`: anyone. A handler opts in with @Public(); grpc.health and
 *   reflection are public by construction.
 * - `service`: a method of an internal-only service, whose caller the
 *   service identity interceptor already proved with `x-service-token`.
 * - `permission`: a verified caller whose roles the policy allows the
 *   handler's @Authorize permission.
 *
 * A method with no entry (one the class does not implement) needs a verified
 * caller, so the RPC surface is closed by default like HTTP.
 */
export type RpcAccess =
  | { kind: 'public' }
  | { kind: 'service' }
  | { kind: 'permission'; permission: Permission };

export const PUBLIC_ACCESS: RpcAccess = { kind: 'public' };
export const SERVICE_ACCESS: RpcAccess = { kind: 'service' };
