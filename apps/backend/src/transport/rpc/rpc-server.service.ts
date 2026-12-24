import {
  Inject,
  Injectable,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryService, ModuleRef, Reflector } from '@nestjs/core';
import type { DescMethod } from '@bufbuild/protobuf';
import {
  createContextValues,
  type ConnectRouter,
  type Interceptor,
} from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { AuditLogService } from '../../common/audit/audit-log.service';
import { AuthorizationService } from '../http/authz/authorization.service';
import {
  DEFAULT_THROTTLER,
  namedThrottles,
} from '../http/guards/throttle-limits';
import { createLogger } from '../../kernel/observability/logger';
import { REQUEST_MAX_BYTES } from '../../config/http.constants';
import {
  RATE_LIMIT,
  type RateLimitPort,
} from '../../infrastructure/ratelimit/ratelimit.port';
import { PUBLIC_ACCESS } from './rpc-access';
import { RPC_PEER_ADDRESS, RpcAuthzService } from './rpc-authz.service';
import { withCors, type RpcRequestHandler } from './rpc-cors';
import { RpcListener } from './rpc-listener';
import { type RpcTier } from './rpc-service.decorator';
import { ReflectionIndex, REFLECTION_SERVICES } from './reflection';
import { StandardHealth } from './standard-health';
import { Health } from '../../gen/grpc/health/v1/health_pb';
import { correlationInterceptor } from './interceptors/correlation.interceptor';
import { metricsInterceptor } from './interceptors/metrics.interceptor';
import { errorsInterceptor } from './interceptors/errors.interceptor';
import { authenticationInterceptor } from './interceptors/authentication.interceptor';
import { tenantInterceptor } from './interceptors/tenant.interceptor';
import { auditInterceptor } from './interceptors/audit.interceptor';
import { authorizationInterceptor } from './interceptors/authorization.interceptor';
import { validationInterceptor } from './interceptors/validation.interceptor';
import {
  serviceCallers,
  serviceIdentityInterceptor,
} from './interceptors/service-identity.interceptor';
import { accessLogInterceptor } from './interceptors/access-log.interceptor';
import { clientVersionInterceptor } from './interceptors/client-version.interceptor';
import { humanCheckInterceptor } from './interceptors/human-check.interceptor';
import {
  HUMAN_CHECK,
  type HumanCheckPort,
} from '../../infrastructure/human-check/human-check.port';
import {
  admissionInterceptor,
  STREAM_DEFAULTS,
} from './interceptors/admission.interceptor';
import { tenantQuota } from '../pipeline/quotas';
import {
  rateLimitInterceptor,
  type RpcThrottle,
  type RpcThrottleScope,
} from './interceptors/ratelimit.interceptor';
import { bindMethods, RpcHandlerIndex } from './rpc-handler-index';

/** @Authorize actions that only read; their successful calls log at debug. */
const READ_ACTIONS = new Set(['read', 'list']);

/** A listener starts only for the tiers given a port (the role decides). */
export interface RpcServerOptions {
  publicPort?: number;
  adminPort?: number;
  internalPort?: number;
  /** Mutual TLS on the internal listener (MTLS_DIR). */
  internalTls?: { ca: string; cert: string; key: string };
  host?: string;
  /** Serve grpc.reflection on every listener (config/grpc-reflection.ts). */
  reflection: boolean;
  /** Browser origins allowed to call the public and admin listeners. */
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
  adminPort?: number;
  internalPort?: number;
}

/**
 * Serves every @RpcService provider over Connect, gRPC and gRPC-Web.
 *
 * One listener per tier: public services on the public port, `admin` services
 * on the admin port only and `internal` ones on the internal port only (health
 * on each), so which tier an RPC belongs to is decided by which port routes
 * it, and the network decides who reaches that port. Each call passes
 * through, outermost first: RED metrics, trace and correlation id, the
 * access log, error mapping, the oldest app version it works with (public and
 * admin tiers), admission control (in-flight cap and server
 * deadline), the service identity (internal tier only), rate limiting by
 * address, the human check (@RequireHumanCheck), authentication, rate limiting
 * by user and tenant (both limits: public and admin tiers), tenant scope, audit, authorization (@Authorize
 * / @Public), input validation (the contract's rules), then the handler.
 *
 * The handlers and their rules come from RpcHandlerIndex
 * (rpc-handler-index.ts), whose build runs the startup checks: a served
 * contract method with no handler, a public or admin handler declaring
 * neither @Authorize nor @Public, a request field with no rule. Startup
 * also fails when the internal listener would open with no service caller
 * configured.
 */
@Injectable()
export class RpcServer implements BeforeApplicationShutdown {
  private readonly logger = createLogger('rpc');
  private readonly listeners: RpcListener[] = [];
  private readonly health: StandardHealth[] = [];
  /** Handlers and their per-method rules, built at start (rpc-handler-index.ts). */
  private handlers!: RpcHandlerIndex;

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly reflector: Reflector,
    private readonly authz: RpcAuthzService,
    private readonly auditLog: AuditLogService,
    private readonly authorization: AuthorizationService,
    private readonly config: ConfigService,
    @Inject(RATE_LIMIT) private readonly rateLimit: RateLimitPort,
    private readonly moduleRef: ModuleRef,
  ) {}

  async start(options: RpcServerOptions): Promise<RpcServerAddresses> {
    this.handlers = new RpcHandlerIndex(
      this.discovery,
      this.reflector,
      this.config,
    );
    const { services, access, auditTargets, humanChecks } = this.handlers;
    // grpc.health and reflection are registered outside discovery and are
    // public by construction.
    const builtIn = [
      Health,
      ...(options.reflection ? REFLECTION_SERVICES : []),
    ];
    for (const d of builtIn) {
      for (const m of d.methods) access.set(m, PUBLIC_ACCESS);
    }
    const exempt = (m: DescMethod) => builtIn.includes(m.parent);
    const isRead = (m: DescMethod) => {
      const a = access.get(m);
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
      ...(tier !== 'internal'
        ? [
            clientVersionInterceptor(
              this.config.get<string>('MIN_CLIENT_VERSIONS'),
            ),
          ]
        : []),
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
      ...(tier !== 'internal' ? [this.rateLimiter(exempt, 'ip')] : []),
      ...(tier === 'public' && humanChecks.size > 0
        ? [humanCheckInterceptor(this.humanCheck(), (m) => humanChecks.get(m))]
        : []),
      authenticationInterceptor(this.authz),
      ...(tier !== 'internal' ? [this.rateLimiter(exempt, 'user')] : []),
      tenantInterceptor(),
      auditInterceptor(this.auditLog, (m) => auditTargets.get(m)),
      authorizationInterceptor(this.authorization, (m) => access.get(m)),
      validationInterceptor,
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
                    .filter((s) => s.tiers.every((t) => t === 'internal'))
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
    // Both are called from browsers: the apps, and the console.
    for (const tier of ['public', 'admin'] as const) {
      const port = options[`${tier}Port`];
      if (port === undefined) continue;
      const listener = new RpcListener(
        withCors(options.corsOrigins, handlerFor(tier)),
      );
      this.listeners.push(listener);
      addresses[`${tier}Port`] = await listener.listen(port, host);
    }
    if (options.internalPort !== undefined) {
      const callers = this.serviceCallers();
      if (callers.length === 0) {
        throw new Error(
          'The internal RPC listener needs a service caller: set SERVICE_CALLER_TOKENS (one token per calling service) or SERVICE_TOKEN',
        );
      }
      // The shared SERVICE_TOKEN has no tenant or method list, so it may do
      // anything; production needs every caller bound (env validation already
      // refuses the unbound entries of SERVICE_CALLER_TOKENS).
      if (this.strictProduction() && callers.some((c) => c.unbound)) {
        throw new Error(
          'In production the internal RPC listener needs SERVICE_CALLER_TOKENS with each caller\'s tenants and methods ({"<caller>": {"token": "...", "tenants": ["<tenant>"], "methods": ["<service>/<Method>"]}}); the shared SERVICE_TOKEN cannot be held to any',
        );
      }
      const listener = new RpcListener(
        handlerFor('internal'),
        options.internalTls,
      );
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

  /**
   * The public and admin tiers' rate limiter: `default` on every method but health and
   * reflection, plus the named throttlers a handler selects with @Throttle,
   * with the limits HTTP uses (transport/http/guards/throttle-limits.ts).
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
            : [
                DEFAULT_THROTTLER,
                ...(this.handlers.throttleNames.get(m) ?? []),
              ].map((name) => {
                const t = limits.get(name);
                if (!t) throw new Error(`Unknown throttler "${name}"`);
                return t;
              });
          cache.set(m, throttles);
        }
        return throttles;
      },
      scope,
      tenantQuota(this.config),
    );
  }

  /**
   * Looked up only where a handler asks for it (@RequireHumanCheck), whose
   * module imports HumanCheckModule: the other roles then need neither its
   * settings nor its secret. Missing, the boot fails.
   */
  private humanCheck(): HumanCheckPort {
    return this.moduleRef.get<HumanCheckPort>(HUMAN_CHECK, { strict: false });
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
}
