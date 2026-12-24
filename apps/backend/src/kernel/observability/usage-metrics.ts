import type { Counter, Registry } from 'prom-client';
import { register } from 'prom-client';
import { counter } from './metrics';

export const TENANT_REQUESTS_METRIC = 'tropis_tenant_requests_total';
export const TENANT_EVENTS_METRIC = 'tropis_tenant_events_total';
export const API_CLIENT_REQUESTS_METRIC = 'tropis_api_client_requests_total';

/** Values one label may take before the rest are counted together. */
export const USAGE_LABEL_MAX = 200;
export const OTHER = 'other';

/**
 * Keeps a label with an open set of values bounded: the first `max` values
 * this process sees are counted by name, every later one as `other`. Each
 * distinct value is a time series the metrics store keeps for as long as its
 * retention, so an unbounded label (tenants, clients) grows without end. A
 * busy tenant shows up early and so gets its name; what falls into `other` is
 * the long tail.
 */
export class BoundedLabel {
  private readonly known = new Set<string>();

  constructor(private readonly max: number = USAGE_LABEL_MAX) {}

  of(value: string): string {
    if (this.known.has(value)) return value;
    if (this.known.size >= this.max) return OTHER;
    this.known.add(value);
    return value;
  }
}

const tenants = new BoundedLabel();
const clients = new BoundedLabel();

type Outcome = 'allowed' | 'limited';

/**
 * Who uses the platform, and how much: which tenant's burst it is, and which
 * partner still calls a route that is to be retired. Counted only for a
 * tenant or a key that was verified, so nobody can fill the labels, or charge
 * another tenant, by sending made-up names.
 */
export const usageMetrics = {
  tenantRequest(
    tenantId: string,
    transport: 'http' | 'rpc',
    outcome: Outcome,
    registry: Registry = register,
  ): void {
    const requests: Counter<'tenant' | 'transport' | 'outcome'> = counter(
      TENANT_REQUESTS_METRIC,
      'Authenticated requests per tenant, by transport and whether a quota let them through',
      ['tenant', 'transport', 'outcome'],
      registry,
    );
    requests.inc({ tenant: tenants.of(tenantId), transport, outcome });
  },

  tenantEvent(
    tenantId: string,
    subscription: string,
    registry: Registry = register,
  ): void {
    counter(
      TENANT_EVENTS_METRIC,
      'Events handled per tenant and subscription',
      ['tenant', 'subscription'],
      registry,
    ).inc({ tenant: tenants.of(tenantId), subscription });
  },

  apiClientRequest(
    keyId: string,
    route: string,
    outcome: Outcome,
    registry: Registry = register,
  ): void {
    counter(
      API_CLIENT_REQUESTS_METRIC,
      'Signed requests per API key and route, by whether its quota let them through',
      ['client', 'route', 'outcome'],
      registry,
    ).inc({ client: clients.of(keyId), route, outcome });
  },
};
