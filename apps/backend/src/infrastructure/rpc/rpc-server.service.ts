import {
  Inject,
  Injectable,
  type BeforeApplicationShutdown,
  type Type,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryService, Reflector } from '@nestjs/core';
import type { DescMethod, DescService } from '@bufbuild/protobuf';
import {
  createContextValues,
  type ConnectRouter,
  type Interceptor,
  type ServiceImpl,
} from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { AuditLogService } from '../../common/audit/audit-log.service';
import { AUDITED_KEY } from '../../common/audit/audited.decorator';
import { AuthorizationService } from '../../common/authz/authorization.service';
import { permissionOf } from '../../common/authz/authorize.decorator';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import {
  DEFAULT_THROTTLER,
  namedThrottles,
  selectsThrottler,
} from '../../common/guards/throttle-limits';
import { createLogger } from '../../common/observability/logger';
import { REQUEST_MAX_BYTES } from '../../config/http.constants';
import { RATE_LIMIT, type RateLimitPort } from '../ratelimit/ratelimit.port';
import { PUBLIC_ACCESS, SERVICE_ACCESS, type RpcAccess } from './rpc-access';
import { RPC_PEER_ADDRESS, RpcAuthzService } from './rpc-authz.service';
import { withCors, type RpcRequestHandler } from './rpc-cors';
import { RpcListener } from './rpc-listener';
import {
  RPC_SERVICE_KEY,
  RPC_TIERS,
  type RpcServiceMetadata,
  type RpcTier,
} from './rpc-service.decorator';
import { ReflectionIndex, REFLECTION_SERVICES } from './reflection';
import { StandardHealth } from './standard-health';
import { Health } from '../../gen/grpc/health/v1/health_pb';
import { correlationInterceptor } from './interceptors/correlation.interceptor';
import { metricsInterceptor } from './interceptors/metrics.interceptor';
import { errorsInterceptor } from './interceptors/errors.interceptor';
import { authenticationInterceptor } from './interceptors/authentication.interceptor';
import { tenantInterceptor } from './interceptors/tenant.interceptor';
import {
  auditInterceptor,
  type RpcAuditTarget,
} from './interceptors/audit.interceptor';
import { authorizationInterceptor } from './interceptors/authorization.interceptor';
import { validationInterceptor } from './interceptors/validation.interceptor';
import {
  serviceCallers,
  serviceIdentityInterceptor,
} from './interceptors/service-identity.interceptor';
import { accessLogInterceptor } from './interceptors/access-log.interceptor';
import {
  admissionInterceptor,
  STREAM_DEFAULTS,
} from './interceptors/admission.interceptor';
import {
  rateLimitInterceptor,
  type RpcThrottle,
  type RpcThrottleScope,
} from './interceptors/ratelimit.interceptor';
import { RPC_VALIDATE_KEY } from './rpc-validate.decorator';

/** @Authorize actions that only read; their successful calls log at debug. */
const READ_ACTIONS = new Set(['read', 'list']);

/** A listener starts only for the tiers given a port (the role decides). */
export interface RpcServerOptions {
  publicPort?: number;
  internalPort?: number;
  host?: string;
  /** Serve grpc.reflection on both listeners (config/grpc-reflection.ts). */
  reflection: boolean;
  /** Browser origins allowed to call the public listener. */
  corsOrigins: readonly string[];
  /** Unary calls each listener runs at once before shedding (RPC_MAX_IN_FLIGHT). */
  maxInFlight: number;
  /** Stream limits per listener (admission.interceptor.ts); STREAM_DEFAULTS when left out. */
  maxStreams?: number;
  maxStreamsPerAddress?: number;
  streamLifetimeMs?: number;
}

export interface RpcServerAddresses {
  publicPort?: number;
  internalPort?: number;
}

interface RegisteredService {
  service: DescService;
  tiers: readonly RpcTier[];
  instance: object;
  className: string;
}

/** A service instance's method table, keyed by the generated `localName`. */
type MethodTable = Record<string, (...args: unknown[]) => unknown>;

/**
 * Serves every @RpcService provider over Connect, gRPC and gRPC-Web.
 *
 * Two listeners, one per tier: public services (and health) on the public
 * port, `internal` services (and health) on the internal port only, so which
 * tier an RPC belongs to is decided by which port routes it. Each call passes
 * through, outermost first: RED metrics, trace and correlation id, the
 * access log, error mapping, admission control (in-flight cap and server
 * deadline), the service identity (internal tier only), authentication, rate
 * limiting (public tier only), tenant scope, audit, authorization (@Authorize
 * / @Public), input validation (@RpcValidate), then the handler.
 *
 * Startup fails when a handler declares neither @Authorize nor @Public (on a
 * service served publicly), or when its request message has fields but it
 * declares no @RpcValidate, so no RPC is open or takes unchecked input by
 * omission. It also fails when the internal listener would open with no
 * service caller configured.
 */
@Injectable()
export class RpcServer implements BeforeApplicationShutdown {
  private readonly logger = createLogger('rpc');
  private readonly listeners: RpcListener[] = [];
  private readonly health: StandardHealth[] = [];
  private readonly auditTargets = new Map<DescMethod, RpcAuditTarget>();
  private readonly access = new Map<DescMethod, RpcAccess>();
  /** Named throttlers each method selects with @Throttle, beyond `default`. */
  private readonly throttleNames = new Map<DescMethod, string[]>();
  private readonly validators = new Map<DescMethod, Type<object>>();

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly reflector: Reflector,
    private readonly authz: RpcAuthzService,
    private readonly auditLog: AuditLogService,
    private readonly authorization: AuthorizationService,
    private readonly config: ConfigService,
    @Inject(RATE_LIMIT) private readonly rateLimit: RateLimitPort,
  ) {}

  async start(options: RpcServerOptions): Promise<RpcServerAddresses> {
    const services = this.discoverServices();
    for (const s of services) this.indexHandlers(s);
    // grpc.health and reflection are registered outside discovery and are
    // public by construction.
    const builtIn = [
      Health,
      ...(options.reflection ? REFLECTION_SERVICES : []),
    ];
    for (const d of builtIn) {
      for (const m of d.methods) this.access.set(m, PUBLIC_ACCESS);
    }
    const exempt = (m: DescMethod) => builtIn.includes(m.parent);
    const isRead = (m: DescMethod) => {
      const a = this.access.get(m);
      return (
        exempt(m) ||
        (a?.kind === 'permission' && READ_ACTIONS.has(a.permission.action))
      );
    };

    const chain = (tier: RpcTier, identity: Interceptor[]): Interceptor[] => [
      metricsInterceptor(),
      correlationInterceptor,
      accessLogInterceptor(isRead),
      errorsInterceptor,
      admissionInterceptor({
        tier,
        maxInFlight: options.maxInFlight,
        exempt,
        maxStreams: options.maxStreams ?? STREAM_DEFAULTS.maxStreams,
        maxStreamsPerAddress:
          options.maxStreamsPerAddress ?? STREAM_DEFAULTS.maxStreamsPerAddress,
        streamLifetimeMs:
          options.streamLifetimeMs ?? STREAM_DEFAULTS.streamLifetimeMs,
      }),
      ...identity,
      // Per address before the token is verified, per user after
      // (ratelimit.interceptor.ts).
      ...(tier === 'public' ? [this.rateLimiter(exempt, 'ip')] : []),
      authenticationInterceptor(this.authz),
      ...(tier === 'public' ? [this.rateLimiter(exempt, 'user')] : []),
      tenantInterceptor(),
      auditInterceptor(this.auditLog, (m) => this.auditTargets.get(m)),
      authorizationInterceptor(this.authorization, (m) => this.access.get(m)),
      validationInterceptor((m) => this.validators.get(m)),
    ];

    const handlerFor = (tier: RpcTier): RpcRequestHandler => {
      const own = services.filter((s) => s.tiers.includes(tier));
      const descs = own.map((s) => s.service);
      const health = new StandardHealth(descs);
      this.health.push(health);
      const routes = (router: ConnectRouter) => {
        for (const s of own) router.service(s.service, bindMethods(s));
        health.register(router);
        if (options.reflection) {
          new ReflectionIndex([
            ...descs,
            Health,
            ...REFLECTION_SERVICES,
          ]).register(router);
        }
      };
      const identity =
        tier === 'internal'
          ? [
              serviceIdentityInterceptor(
                () => this.serviceCallers(),
                new Set(
                  own
                    .filter((s) => !s.tiers.includes('public'))
                    .map((s) => s.service.typeName),
                ),
              ),
            ]
          : [];
      return connectNodeAdapter({
        routes,
        interceptors: chain(tier, identity),
        readMaxBytes: REQUEST_MAX_BYTES,
        contextValues: (req) => {
          const values = createContextValues();
          values.set(RPC_PEER_ADDRESS, req.socket.remoteAddress);
          return values;
        },
      }) as RpcRequestHandler;
    };

    const host = options.host ?? '0.0.0.0';
    const addresses: RpcServerAddresses = {};
    if (options.publicPort !== undefined) {
      const listener = new RpcListener(
        withCors(options.corsOrigins, handlerFor('public')),
      );
      this.listeners.push(listener);
      addresses.publicPort = await listener.listen(options.publicPort, host);
    }
    if (options.internalPort !== undefined) {
      const callers = this.serviceCallers();
      if (callers.length === 0) {
        throw new Error(
          'The internal RPC listener needs a service caller: set SERVICE_CALLER_TOKENS (one token per calling service) or SERVICE_TOKEN',
        );
      }
      // The shared SERVICE_TOKEN has no tenant list, so it may act for any
      // tenant; production needs every caller bound (env validation already
      // refuses the unbound entries of SERVICE_CALLER_TOKENS).
      if (this.strictProduction() && callers.some((c) => c.unbound)) {
        throw new Error(
          'In production the internal RPC listener needs SERVICE_CALLER_TOKENS with each caller\'s tenants ({"<caller>": {"token": "...", "tenants": ["<tenant>"]}}); the shared SERVICE_TOKEN cannot be held to tenants',
        );
      }
      const listener = new RpcListener(handlerFor('internal'));
      this.listeners.push(listener);
      addresses.internalPort = await listener.listen(
        options.internalPort,
        host,
      );
    }
    for (const s of services) {
      this.logger.info('service-registered', 'RPC service registered', {
        'rpc.service': s.service.typeName,
        'rpc.handler': s.className,
        'rpc.tiers': s.tiers.join(','),
      });
    }
    return addresses;
  }

  /**
   * Reports NOT_SERVING, then stops the listeners once calls drain. The role
   * bootstrap calls it on SIGTERM before any module is torn down;
   * beforeApplicationShutdown is the fallback for an app closed another way.
   * Safe to call twice.
   */
  async stop(): Promise<void> {
    for (const h of this.health) h.drain();
    await Promise.all(this.listeners.map((l) => l.close()));
    this.listeners.length = 0;
    this.health.length = 0;
  }

  beforeApplicationShutdown(): Promise<void> {
    return this.stop();
  }

  private discoverServices(): RegisteredService[] {
    const found: RegisteredService[] = [];
    const seen = new Map<string, string>();
    for (const wrapper of this.discovery.getProviders()) {
      const instance: unknown = wrapper.instance;
      const { metatype } = wrapper;
      if (!instance || typeof metatype !== 'function') continue;
      const meta = this.reflector.get<RpcServiceMetadata | undefined>(
        RPC_SERVICE_KEY,
        metatype,
      );
      if (!meta) continue;
      for (const tier of meta.tiers) {
        if (!RPC_TIERS.includes(tier)) {
          throw new Error(`${metatype.name}: unknown RPC tier "${tier}"`);
        }
        const key = `${tier}:${meta.service.typeName}`;
        const other = seen.get(key);
        if (other && other !== metatype.name) {
          throw new Error(
            `${meta.service.typeName} is implemented by both ${other} and ${metatype.name}`,
          );
        }
        seen.set(key, metatype.name);
      }
      if (found.some((s) => s.instance === instance)) continue;
      found.push({
        service: meta.service,
        tiers: meta.tiers,
        instance: instance as object,
        className: metatype.name,
      });
    }
    return found;
  }

  /**
   * The public tier's rate limiter: `default` on every method but health and
   * reflection, plus the named throttlers a handler selects with @Throttle,
   * with the limits HTTP uses (common/guards/throttle-limits.ts).
   */
  private rateLimiter(
    exempt: (m: DescMethod) => boolean,
    scope: RpcThrottleScope,
  ): Interceptor {
    const limits = new Map<string, RpcThrottle>(
      namedThrottles(this.config).map((t) => [
        t.name,
        {
          name: t.name,
          limit: t.limit,
          windowSeconds: Math.max(1, Math.ceil(t.ttl / 1000)),
        },
      ]),
    );
    const cache = new Map<DescMethod, RpcThrottle[]>();
    return rateLimitInterceptor(
      this.rateLimit,
      (m) => {
        let throttles = cache.get(m);
        if (!throttles) {
          throttles = exempt(m)
            ? []
            : [DEFAULT_THROTTLER, ...(this.throttleNames.get(m) ?? [])].map(
                (name) => {
                  const t = limits.get(name);
                  if (!t) throw new Error(`Unknown throttler "${name}"`);
                  return t;
                },
              );
          cache.set(m, throttles);
        }
        return throttles;
      },
      scope,
    );
  }

  /** NODE_ENV=production without the dev-cluster opt-out. */
  private strictProduction(): boolean {
    const devCluster = this.config.get<string | boolean>('ALLOW_DEV_SECRETS');
    return (
      this.config.get<string>('NODE_ENV') === 'production' &&
      devCluster !== true &&
      devCluster !== 'true'
    );
  }

  private serviceCallers() {
    return serviceCallers(
      this.config.get<string>('SERVICE_CALLER_TOKENS'),
      this.config.get<string>('SERVICE_TOKEN'),
    );
  }

  private indexHandlers(s: RegisteredService): void {
    const table = s.instance as MethodTable;
    const owner = s.instance.constructor;
    const internalOnly = !s.tiers.includes('public');
    const throttlerNames = namedThrottlerNames(this.config);
    for (const method of s.service.methods) {
      const fn = table[method.localName];
      if (typeof fn !== 'function') continue;
      const where = `${s.className}.${method.localName}`;
      this.access.set(method, this.accessOf(where, fn, owner, internalOnly));
      const selected = throttlerNames.filter(
        (name) =>
          name !== DEFAULT_THROTTLER && selectsThrottler([fn, owner], name),
      );
      if (selected.length > 0) this.throttleNames.set(method, selected);
      const dto = this.reflector.get<Type<object> | undefined>(
        RPC_VALIDATE_KEY,
        fn,
      );
      if (dto) {
        this.validators.set(method, dto);
      } else if (method.input.fields.length > 0) {
        throw new Error(
          `${where}: ${method.input.typeName} has fields but the handler declares no @RpcValidate`,
        );
      }
      this.auditTargets.set(method, {
        action: this.reflector.getAllAndOverride<string | undefined>(
          AUDITED_KEY,
          [fn, owner],
        ),
        resource: where,
      });
    }
  }

  /**
   * A handler's access. A method of a publicly served service must declare
   * exactly one of @Authorize or @Public: an omission would otherwise leave
   * it open to any caller, since the primary API is RPC. An internal-only
   * service's caller is proven by its service token instead.
   */
  private accessOf(
    where: string,
    fn: object,
    owner: object,
    internalOnly: boolean,
  ): RpcAccess {
    const permission = permissionOf(this.reflector, fn, owner);
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(
      IS_PUBLIC_KEY,
      [fn as () => void, owner as () => void],
    );
    if (permission && isPublic) {
      throw new Error(`${where}: declares both @Authorize and @Public`);
    }
    if (permission) return { kind: 'permission', permission };
    if (isPublic) return PUBLIC_ACCESS;
    if (internalOnly) return SERVICE_ACCESS;
    throw new Error(
      `${where}: declares neither @Authorize nor @Public; every public RPC states who may call it`,
    );
  }
}

/** The names of the configured throttlers (common/guards/throttle-limits.ts). */
function namedThrottlerNames(config: ConfigService): string[] {
  return namedThrottles(config).map((t) => t.name);
}

/**
 * The implementation object Connect calls, with each method bound to the Nest
 * instance. Methods the class does not define answer UNIMPLEMENTED. The
 * signatures were checked where it matters, on the class itself
 * (`implements ServiceImpl<typeof Service>`), which the service descriptor
 * here no longer carries.
 */
function bindMethods(s: RegisteredService): Partial<ServiceImpl<DescService>> {
  const table = s.instance as MethodTable;
  const impl: MethodTable = {};
  for (const method of s.service.methods) {
    const fn = table[method.localName];
    if (typeof fn === 'function')
      impl[method.localName] = fn.bind(s.instance) as MethodTable[string];
  }
  return impl as unknown as Partial<ServiceImpl<DescService>>;
}
