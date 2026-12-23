import { createContextKey, type Interceptor } from '@connectrpc/connect';
import { timingSafeEqual } from 'crypto';
import { AppError } from '../../../kernel/errors';
import { createLogger } from '../../../kernel/observability/logger';

const logger = createLogger('rpc-caller');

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

/** Every method: the unbound development callers only, never a listed one. */
export const ANY_METHOD = '*';

/** One internal caller: its token, the tenants it serves, the methods it uses. */
export interface ServiceCaller {
  name: string;
  token: string;
  tenants: readonly string[] | typeof ANY_TENANT;
  /** `<service>/<Method>`, or `<service>/*` for a whole service. */
  methods: readonly string[] | typeof ANY_METHOD;
  /**
   * No tenant or method list was given: the legacy `"<caller>": "<token>"` form or the
   * shared SERVICE_TOKEN, which may call anything for any tenant. Accepted only outside
   * production (RpcServer refuses to open the internal tier with one).
   */
  unbound?: true;
}

type CallerEntry =
  | string
  | { token: string; tenants: string[] | '*'; methods: string[] };

/**
 * The callers the internal tier accepts: each entry of SERVICE_CALLER_TOKENS,
 * `{"<caller>": {"token": "...", "tenants": ["acme"] | "*", "methods":
 * ["<service>/<Method>"]}}`, one token per calling service, so a caller is
 * named in the logs, revoked alone and held to its own tenants and methods; or, while that map is empty, the shared SERVICE_TOKEN
 * as the single caller `shared`. Why the tenants: the caller picks the
 * tenant with X-Tenant-ID, so without a list one leaked token reads every
 * tenant's users. Why the methods: a token proves who calls, not what it may
 * do, so without a list the caller that sends invoices could also delete
 * accounts the day such a method exists.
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
        ? {
            name,
            token: entry,
            tenants: ANY_TENANT,
            methods: ANY_METHOD,
            unbound: true,
          }
        : { name, ...entry },
  );
  if (callers.length > 0) return callers;
  return sharedToken
    ? [
        {
          name: SHARED_SERVICE_CALLER,
          token: sharedToken,
          tenants: ANY_TENANT,
          methods: ANY_METHOD,
          unbound: true,
        },
      ]
    : [];
}

/** Whether the caller's list names the method, or its whole service. */
export function mayCall(
  caller: Pick<ServiceCaller, 'methods'>,
  service: string,
  method: string,
): boolean {
  return (
    caller.methods === ANY_METHOD ||
    caller.methods.includes(`${service}/${method}`) ||
    caller.methods.includes(`${service}/*`)
  );
}

/**
 * The internal tier's service identity: every call to a guarded service
 * carries `x-service-token`, compared constant-time against every configured
 * caller's token, and the matching caller's name is stored for the access
 * log and the audit trail. A caller then reaches only the methods its entry
 * lists. It runs before authorization and validation, so a caller without the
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
    // Before the method check, so a refusal is logged under its caller.
    req.contextValues.set(RPC_SERVICE_CALLER, caller.name);
    req.contextValues.set(RPC_SERVICE_CALLER_TENANTS, caller.tenants);
    if (!mayCall(caller, req.service.typeName, req.method.name)) {
      logger.warn(
        'caller-method-refused',
        'Internal caller asked for a method outside its list; refused',
        {
          'rpc.caller': caller.name,
          'rpc.service': req.service.typeName,
          'rpc.method': req.method.name,
        },
      );
      throw new AppError('FORBIDDEN', {
        detail: `Caller ${caller.name} may not call this method`,
      });
    }
    return next(req);
  };
}
