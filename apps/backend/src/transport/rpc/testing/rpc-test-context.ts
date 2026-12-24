import { create } from '@bufbuild/protobuf';
import type { DescMethod } from '@bufbuild/protobuf';
import {
  createContextValues,
  createHandlerContext,
  type HandlerContext,
} from '@connectrpc/connect';
import { Reflector } from '@nestjs/core';
import type { AuthorizationService } from '../../http/authz/authorization.service';
import { ownerId, permissionOf } from '../../http/authz/authorize.decorator';
import { HealthService } from '../../../gen/health/v1/health_pb';
import {
  callerOf,
  RPC_CREDENTIALS,
  subjectOf,
  type RpcAuthzService,
  type RpcCredentials,
} from '../rpc-authz.service';
import { AppError } from '../../../kernel/errors';
import { toConnectError } from '../rpc-errors';
import {
  RPC_SERVICE_KEY,
  type RpcServiceMetadata,
} from '../rpc-service.decorator';
import { rpcFieldViolations } from '../rpc-validation';

/**
 * A handler context as the RpcServer interceptors would hand it to a handler,
 * for calling an RPC controller method directly in a unit test. Credentials
 * are resolved by the real RpcAuthzService from the given headers.
 */
export async function rpcTestContext(
  authz: RpcAuthzService,
  headers: Record<string, string> = {},
  method: DescMethod = HealthService.method.check,
): Promise<HandlerContext> {
  return rpcContextFor(
    await authz.authenticate(new Headers(headers)),
    headers,
    method,
  );
}

/** A handler context carrying already-resolved credentials. */
export function rpcContextFor(
  credentials: RpcCredentials,
  headers: Record<string, string> = {},
  method: DescMethod = HealthService.method.check,
): HandlerContext {
  const requestHeader = new Headers(headers);
  const values = createContextValues();
  values.set(RPC_CREDENTIALS, credentials);
  return createHandlerContext({
    service: method.parent,
    method,
    protocolName: 'connect',
    requestMethod: 'POST',
    url: `/${method.parent.typeName}/${method.name}`,
    requestHeader,
    contextValues: values,
  });
}

/** `authorization: Bearer <token>` headers. */
export const bearer = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

/** An RPC controller as the RpcServer calls it: every method takes (req, ctx). */
export type RpcCalls<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (req: A[0], ctx: HandlerContext) => R
    : T[K];
};

/**
 * Wraps a controller so each call first runs the @Authorize check and the
 * contract's request rules the RPC interceptors run, with the same errors, before
 * the method.
 */
export function withAuthorization<T extends object>(
  controller: T,
  authorization: AuthorizationService,
): RpcCalls<T> {
  const reflector = new Reflector();
  return new Proxy(controller, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      return async (req: unknown, ctx: HandlerContext) => {
        const permission = permissionOf(reflector, method, target.constructor);
        if (permission) {
          const caller = callerOf(ctx.values.get(RPC_CREDENTIALS));
          try {
            await authorization.assert({
              subject: subjectOf(caller),
              resource: permission.resource,
              action: permission.action,
              owner: ownerId(permission, caller.sub, req),
              transport: 'rpc',
            });
          } catch (err) {
            throw toConnectError(err);
          }
        }
        const input = inputOf(reflector, target.constructor, prop);
        if (input) {
          // Tests may pass a plain object, or one without every field.
          const violations = rpcFieldViolations(
            input,
            create(input, req as Record<string, unknown>),
          );
          if (violations.length) {
            throw toConnectError(AppError.validation(violations));
          }
        }
        const result: unknown = method.call(target, req, ctx);
        return result;
      };
    },
  }) as unknown as RpcCalls<T>;
}

/** The request message of a controller's method, from its contract. */
function inputOf(
  reflector: Reflector,
  controller: object,
  method: PropertyKey,
) {
  const meta = reflector.get<RpcServiceMetadata | undefined>(
    RPC_SERVICE_KEY,
    controller as () => void,
  );
  return meta?.service.methods.find((m) => m.localName === method)?.input;
}
