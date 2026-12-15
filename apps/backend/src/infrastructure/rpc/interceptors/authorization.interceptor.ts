import type { DescMethod } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import type { AuthorizationService } from '../../../common/authz/authorization.service';
import type { RpcAccess } from '../rpc-access';
import { callerOf, RPC_CREDENTIALS } from '../rpc-authz.service';

/**
 * Enforces each method's access (rpc-access.ts): a public or service method
 * runs as is; any other runs only for a verified caller, and one with
 * @Authorize only when the policy allows the caller's roles. Innermost before
 * validation, so a denial is audited like any other failure.
 */
export function authorizationInterceptor(
  authorization: AuthorizationService,
  accessOf: (method: DescMethod) => RpcAccess | undefined,
): Interceptor {
  return (next) => async (req) => {
    const access = accessOf(req.method);
    if (access?.kind === 'public' || access?.kind === 'service') {
      return next(req);
    }
    const caller = callerOf(req.contextValues.get(RPC_CREDENTIALS));
    if (access?.kind === 'permission') {
      await authorization.assert(caller.roles, access.permission);
    }
    return next(req);
  };
}
