import type { ConfigService } from '@nestjs/config';
import type { DiscoveryService, Reflector } from '@nestjs/core';
import {
  ScalarType,
  type DescMethod,
  type DescService,
} from '@bufbuild/protobuf';
import type { ServiceImpl } from '@connectrpc/connect';
import {
  AUDITED_KEY,
  AUDIT_TARGET_KEY,
} from '../../common/audit/audited.decorator';
import { permissionOf } from '../http/authz/authorize.decorator';
import { IS_PUBLIC_KEY } from '../http/decorators/public.decorator';
import {
  DEFAULT_THROTTLER,
  namedThrottles,
  selectsThrottler,
} from '../http/guards/throttle-limits';
import { PUBLIC_ACCESS, SERVICE_ACCESS, type RpcAccess } from './rpc-access';
import {
  RPC_SERVICE_KEY,
  RPC_TIERS,
  type RpcServiceMetadata,
  type RpcTier,
} from './rpc-service.decorator';
import { HUMAN_CHECK_KEY } from './require-human-check.decorator';
import type { RpcAuditTarget } from './interceptors/audit.interceptor';
import { fieldsWithoutRules } from './rpc-validation';

export interface RegisteredService {
  service: DescService;
  tiers: readonly RpcTier[];
  instance: object;
  className: string;
}

/** A service instance's method table, keyed by the generated `localName`. */
type MethodTable = Record<string, (...args: unknown[]) => unknown>;

/**
 * What the RPC server knows about its handlers, built once at boot from every
 * @RpcService provider: the services and their tiers, and per method its
 * access rule, named throttlers and audit target. The
 * server (rpc-server.service.ts) builds its interceptor chain from it.
 *
 * Building it is where the startup checks run: a served contract method with
 * no handler (unless deprecated), a public handler declaring neither @Authorize nor @Public (or
 * both), a request field with no rule in the contract, an audit target the
 * request does not have, a service implemented
 * twice or an unknown tier stop the boot.
 */
export class RpcHandlerIndex {
  readonly services: RegisteredService[];
  readonly access = new Map<DescMethod, RpcAccess>();
  readonly auditTargets = new Map<DescMethod, RpcAuditTarget>();
  /** Named throttlers each method selects with @Throttle, beyond `default`. */
  readonly throttleNames = new Map<DescMethod, string[]>();
  /** The human check each method asks for (@RequireHumanCheck). */
  readonly humanChecks = new Map<DescMethod, string>();

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
  ) {
    this.services = this.discoverServices();
    for (const s of this.services) this.indexHandlers(s);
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

  private indexHandlers(s: RegisteredService): void {
    const table = s.instance as MethodTable;
    const owner = s.instance.constructor;
    const internalOnly = s.tiers.every((tier) => tier === 'internal');
    const throttlerNames = namedThrottlerNames(this.config);
    // Every method of a served contract has a handler: a missing one would
    // start fine and answer UNIMPLEMENTED to its first caller. `implements
    // ServiceImpl<...>` catches it at compile time only where it is written.
    // A deprecated method may go without: that is how one is retired from an
    // add-only contract, and UNIMPLEMENTED is then the intended answer.
    const served = s.service.methods.filter(
      (m) => typeof table[m.localName] === 'function',
    );
    const missing = s.service.methods
      .filter((m) => !served.includes(m) && !m.deprecated)
      .map((m) => m.localName);
    if (missing.length > 0) {
      throw new Error(
        `${s.className} serves ${s.service.typeName} but has no handler for ${missing.join(', ')}`,
      );
    }
    for (const method of served) {
      const fn = table[method.localName];
      const where = `${s.className}.${method.localName}`;
      this.access.set(method, this.accessOf(where, fn, owner, internalOnly));
      const selected = throttlerNames.filter(
        (name) =>
          name !== DEFAULT_THROTTLER && selectsThrottler([fn, owner], name),
      );
      if (selected.length > 0) this.throttleNames.set(method, selected);
      const action = this.reflector.get<string | undefined>(
        HUMAN_CHECK_KEY,
        fn,
      );
      if (action) this.humanChecks.set(method, action);
      const unruled = fieldsWithoutRules(method.input);
      if (unruled.length > 0) {
        throw new Error(
          `${where}: ${method.input.typeName} has no buf.validate rule for ${unruled.join(', ')}`,
        );
      }
      const targetField = this.reflector.get<string | undefined>(
        AUDIT_TARGET_KEY,
        fn,
      );
      if (targetField && !hasTextField(method, targetField)) {
        throw new Error(
          `${where}: @Audited names the target "${targetField}", which is no text field of ${method.input.typeName}`,
        );
      }
      this.auditTargets.set(method, {
        targetField,
        action: this.reflector.getAllAndOverride<string | undefined>(
          AUDITED_KEY,
          [fn, owner],
        ),
        resource: where,
      });
    }
  }

  /**
   * A handler's access. A method users or admins can reach must declare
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
      `${where}: declares neither @Authorize nor @Public; every public and admin RPC states who may call it`,
    );
  }
}

function hasTextField(method: DescMethod, localName: string): boolean {
  return method.input.fields.some(
    (field) =>
      field.localName === localName &&
      field.fieldKind === 'scalar' &&
      field.scalar === ScalarType.STRING,
  );
}

/** The names of the configured throttlers (transport/http/guards/throttle-limits.ts). */
function namedThrottlerNames(config: ConfigService): string[] {
  return namedThrottles(config).map((t) => t.name);
}

/**
 * The implementation object Connect calls, with each method bound to the Nest
 * instance (indexHandlers has refused a service missing one that is not
 * deprecated). The
 * signatures were checked where it matters, on the class itself
 * (`implements ServiceImpl<typeof Service>`), which the service descriptor
 * here no longer carries.
 */
export function bindMethods(
  s: RegisteredService,
): Partial<ServiceImpl<DescService>> {
  const table = s.instance as MethodTable;
  const impl: MethodTable = {};
  for (const method of s.service.methods) {
    const fn = table[method.localName];
    if (typeof fn === 'function')
      impl[method.localName] = fn.bind(s.instance) as MethodTable[string];
  }
  return impl as unknown as Partial<ServiceImpl<DescService>>;
}
