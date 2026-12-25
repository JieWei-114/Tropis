import { addressBucket, clientAddressOf } from '../pipeline/client-address';
import { Inject, Injectable } from '@nestjs/common';
import {
  createContextKey,
  type ContextValues,
  type HandlerContext,
} from '@connectrpc/connect';
import { AppError } from '../../kernel/errors';
import type { TenantId } from '../../kernel/keyspace';
import {
  TOKEN_VERIFIER,
  bearerFromHeader,
  type Principal,
  type TokenVerifier,
} from '../../kernel/auth/token-verifier.port';
import { AuthorizationService } from '../http/authz/authorization.service';
import { toConnectError } from './rpc-errors';

export interface RpcCaller {
  sub: string;
  email: string;
  roles: string[];
  tenantId: TenantId;
}

/**
 * What the authentication interceptor learned about the caller: the
 * presented bearer token, and either the verified principal or why the
 * token was rejected.
 */
export interface RpcCredentials {
  token?: string;
  principal?: Principal;
  error?: unknown;
}

export const RPC_CREDENTIALS = createContextKey<RpcCredentials>(
  {},
  { description: 'Bearer credentials of the current RPC' },
);

/** Bearer token from the `authorization` header, without the scheme. */
export function bearerToken(headers: Headers): string | undefined {
  return bearerFromHeader(headers.get('authorization'));
}

/** The TCP peer of the call, set per request by the RpcServer's adapter. */
export const RPC_PEER_ADDRESS = createContextKey<string | undefined>(
  undefined,
  { description: 'Remote address of the RPC connection' },
);

/**
 * Client address of an RPC call, for rate limits, lockout and sign-up
 * counters: the right-most X-Forwarded-For hop, else the connection's peer
 * (pipeline/client-address.ts says why only that hop, the HTTP surface's
 * `trust proxy 1`).
 */
export function clientAddress(headers: Headers, values: ContextValues): string {
  return addressBucket(exactClientAddress(headers, values));
}

/** The address itself, for whoever has to be told it rather than count it. */
export function exactClientAddress(
  headers: Headers,
  values: ContextValues,
): string {
  return clientAddressOf(
    headers.get('x-forwarded-for'),
    values.get(RPC_PEER_ADDRESS),
  );
}

/** clientAddress() of a handler's call. */
export function rpcClientAddress(ctx: HandlerContext): string {
  return clientAddress(ctx.requestHeader, ctx.values);
}

/** The caller the credentials name, or the reason there is none. */
export function callerOf(credentials: RpcCredentials): RpcCaller {
  const { token, principal, error } = credentials;
  if (!token) {
    throw toConnectError(
      new AppError('UNAUTHORIZED', { detail: 'Missing authorization token' }),
    );
  }
  if (!principal) {
    throw toConnectError(error ?? new AppError('AUTH_TOKEN_INVALID'));
  }
  return {
    sub: principal.userId,
    email: principal.email,
    roles: principal.roles,
    tenantId: principal.tenantId,
  };
}

/** The caller as the policy's subject. */
export const subjectOf = (
  caller: RpcCaller,
): Pick<Principal, 'userId' | 'tenantId' | 'roles'> => ({
  userId: caller.sub,
  tenantId: caller.tenantId,
  roles: caller.roles,
});

/**
 * Token verification for RPC handlers. The authentication interceptor
 * verifies the bearer token once per call through the shared TokenVerifier
 * (signature, expiry, revocation, account status, tenant membership) and
 * stores the outcome in the handler context; @Authorize on a handler is
 * enforced by the authorization interceptor before it runs, and handlers
 * read the caller with `caller()`.
 */
@Injectable()
export class RpcAuthzService {
  constructor(
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    private readonly authorization: AuthorizationService,
  ) {}

  /** Reads and verifies the bearer token. Never throws. */
  async authenticate(headers: Headers): Promise<RpcCredentials> {
    const token = bearerToken(headers);
    if (!token) return {};
    try {
      return { token, principal: await this.verifier.verify(token) };
    } catch (error) {
      return { token, error };
    }
  }

  /** The authenticated caller, or the reason there is none. */
  caller(ctx: HandlerContext): RpcCaller {
    return callerOf(ctx.values.get(RPC_CREDENTIALS));
  }

  /**
   * The caller when the call carries a token, else undefined. A token that
   * does not verify is rejected rather than treated as anonymous.
   */
  optionalCaller(ctx: HandlerContext): RpcCaller | undefined {
    const { token } = ctx.values.get(RPC_CREDENTIALS);
    return token ? this.caller(ctx) : undefined;
  }

  /**
   * Requires a further permission from inside a handler, where what is needed
   * depends on the request (a field that takes more than the method does).
   */
  assert(
    caller: RpcCaller,
    resource: string,
    action: string,
    owner?: string,
  ): Promise<void> {
    return this.authorization.assert({
      subject: subjectOf(caller),
      resource,
      action,
      owner,
      transport: 'rpc',
    });
  }

  /** What the caller's roles grant (`resource:action`), to show it by. */
  permissions(caller: RpcCaller): Promise<string[]> {
    return this.authorization.permissions(subjectOf(caller));
  }

  /** Bounds a caller-supplied page size so one RPC cannot ask for everything. */
  static clampLimit(
    value: number | undefined,
    fallback: number,
    max: number,
  ): number {
    const n = value && value > 0 ? value : fallback;
    return Math.min(n, max);
  }
}
