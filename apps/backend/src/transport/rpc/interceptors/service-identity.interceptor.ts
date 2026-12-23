import { createContextKey, type Interceptor } from '@connectrpc/connect';
import { timingSafeEqual } from 'crypto';
import { AppError } from '../../../kernel/errors';

export const SERVICE_TOKEN_HEADER = 'x-service-token';

/** Caller name SERVICE_TOKEN identifies when no per-caller tokens are set. */
export const SHARED_SERVICE_CALLER = 'shared';

/** The internal caller a call's `x-service-token` identified. */
export const RPC_SERVICE_CALLER = createContextKey<string | undefined>(
  undefined,
  { description: 'Internal caller named by x-service-token' },
);

/** Every tenant: a caller that works across tenants, named as such. */
export const ANY_TENANT = '*';

/**
 * The tenants the identified caller may act for; undefined when the call came
 * with no service identity (a public-tier call, or an unguarded service).
 * The tenant interceptor checks the call's tenant against it.
 */
export const RPC_SERVICE_CALLER_TENANTS = createContextKey<
  readonly string[] | typeof ANY_TENANT | undefined
>(undefined, { description: 'Tenants the internal caller may act for' });

/** One internal caller, the token it presents and the tenants it serves. */
export interface ServiceCaller {
  name: string;
  token: string;
  tenants: readonly string[] | typeof ANY_TENANT;
  /**
   * No tenant list was given: the legacy `"<caller>": "<token>"` form or the
   * shared SERVICE_TOKEN, which may act for any tenant. Accepted only outside
   * production (RpcServer refuses to open the internal tier with one).
   */
  unbound?: true;
}

type CallerEntry = string | { token: string; tenants: string[] | '*' };

/**
 * The callers the internal tier accepts: each entry of SERVICE_CALLER_TOKENS,
 * `{"<caller>": {"token": "...", "tenants": ["acme"] | "*"}}`, one token per
 * calling service, so a caller is named in the logs, revoked alone and held
 * to its own tenants; or, while that map is empty, the shared SERVICE_TOKEN
 * as the single caller `shared`. Why the tenants: the caller picks the
 * tenant with X-Tenant-ID, so without a list one leaked token reads every
 * tenant's users.
 */
export function serviceCallers(
  callerTokensJson: string | undefined,
  sharedToken: string | undefined,
): ServiceCaller[] {
  const map = JSON.parse(callerTokensJson || '{}') as Record<
    string,
    CallerEntry
  >;
  const callers = Object.entries(map).map(
    ([name, entry]): ServiceCaller =>
      typeof entry === 'string'
        ? { name, token: entry, tenants: ANY_TENANT, unbound: true }
        : { name, token: entry.token, tenants: entry.tenants },
  );
  if (callers.length > 0) return callers;
  return sharedToken
    ? [
        {
          name: SHARED_SERVICE_CALLER,
          token: sharedToken,
          tenants: ANY_TENANT,
          unbound: true,
        },
      ]
    : [];
}

/**
 * The internal tier's service identity: every call to a guarded service
 * carries `x-service-token`, compared constant-time against every configured
 * caller's token, and the matching caller's name is stored for the access
 * log. It runs before authorization and validation, so a caller without the
 * identity learns nothing about a method's input. A role that opens the
 * internal listener with no caller configured fails to start (RpcServer);
 * with none here the guarded services answer NOT_IMPLEMENTED. Only
 * internal-only services are guarded; health, reflection and services also
 * served on the public tier are not, so probes need no token.
 */
export function serviceIdentityInterceptor(
  callers: () => readonly ServiceCaller[],
  guarded: ReadonlySet<string>,
): Interceptor {
  return (next) => async (req) => {
    if (!guarded.has(req.service.typeName)) return next(req);
    const known = callers();
    if (known.length === 0) {
      throw new AppError('NOT_IMPLEMENTED', {
        detail: 'The internal tier is disabled on this server',
      });
    }
    const given = Buffer.from(req.header.get(SERVICE_TOKEN_HEADER) ?? '');
    let caller: ServiceCaller | undefined;
    // Every token is compared, so the time taken does not reveal which
    // caller (if any) matched.
    for (const c of known) {
      const want = Buffer.from(c.token);
      if (given.length === want.length && timingSafeEqual(given, want)) {
        caller ??= c;
      }
    }
    if (!caller) {
      throw new AppError('FORBIDDEN', {
        detail: 'Invalid or missing x-service-token',
      });
    }
    req.contextValues.set(RPC_SERVICE_CALLER, caller.name);
    req.contextValues.set(RPC_SERVICE_CALLER_TENANTS, caller.tenants);
    return next(req);
  };
}
