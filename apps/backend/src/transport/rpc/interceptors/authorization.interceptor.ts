import type { DescMethod } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import type { AuthorizationService } from '../../http/authz/authorization.service';
import { ownerId } from '../../http/authz/authorize.decorator';
import type { RpcAccess } from '../rpc-access';
import { callerOf, RPC_CREDENTIALS, subjectOf } from '../rpc-authz.service';

/**
 * Enforces each method's access (rpc-access.ts): a public method runs as is.
 * A service method does too, unless its caller forwards a user's access token
 * (it acts on that user's behalf) and the token does not verify: running it
 * as the service alone would drop the user it was asked for, from the audit
 * trail and from any check the handler makes. Any other runs only for a
 * verified caller, and one with @Authorize only when the policy allows that
 * caller the action on that owner's record. Innermost before validation, so a
 * denial is audited like any other failure.
 */
export function authorizationInterceptor(
  authorization: AuthorizationService,
  accessOf: (method: DescMethod) => RpcAccess | undefined,
): Interceptor {
  return (next) => async (req) => {
    const access = accessOf(req.method);
    if (access?.kind === 'public') return next(req);
    const credentials = req.contextValues.get(RPC_CREDENTIALS);
    if (access?.kind === 'service' && !credentials.token) return next(req);
    const caller = callerOf(credentials);
    if (access?.kind === 'permission') {
      const { permission } = access;
      await authorization.assert({
        subject: subjectOf(caller),
        resource: permission.resource,
        action: permission.action,
        // A stream has no message yet; an owned resource is then refused.
        owner: ownerId(
          permission,
          caller.sub,
          req.stream ? undefined : req.message,
        ),
        transport: 'rpc',
      });
    }
    return next(req);
  };
}
