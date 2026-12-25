import { AppError } from '../../kernel/errors/app-error';
import type { TenantId } from '../../kernel/keyspace';
import {
  parseTenantId,
  runGlobal,
  runInTenant,
} from '../../kernel/tenant/tenant.context';

/**
 * Tenant scope for background jobs, shared by every jobs adapter.
 *
 * The tenant the job was enqueued for (or that it belongs to none) travels
 * inside the job data under JOB_TENANT_FIELD, next to the trace carrier, and
 * every attempt runs inside that scope. There is no fallback: an attempt whose
 * data carries no scope fails with TENANT_REQUIRED, so a job can never touch
 * tenant data it was not given.
 */
export const JOB_TENANT_FIELD = '__tenant';

export type JobScope =
  | { readonly scope: 'tenant'; readonly tenantId: TenantId }
  | { readonly scope: 'global' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !Buffer.isBuffer(value)
  );
}

/** The scope of a job for `tenantId`; the global one for null. */
export function jobScopeOf(tenantId: TenantId | null): JobScope {
  return tenantId === null
    ? { scope: 'global' }
    : { scope: 'tenant', tenantId: parseTenantId(tenantId) };
}

/** Job data with the scope attached; job data must be a plain object. */
export function attachJobScope<T>(data: T, scope: JobScope): T {
  if (!isRecord(data)) {
    throw new TypeError('Job data must be a plain object to carry its tenant');
  }
  return { ...data, [JOB_TENANT_FIELD]: scope } as T;
}

function parseScope(raw: unknown): JobScope | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.scope === 'global') return { scope: 'global' };
  if (raw.scope === 'tenant') {
    return { scope: 'tenant', tenantId: parseTenantId(raw.tenantId) };
  }
  return undefined;
}

export function detachJobScope(data: unknown): {
  data: unknown;
  scope: JobScope | undefined;
} {
  if (!isRecord(data) || !(JOB_TENANT_FIELD in data)) {
    return { data, scope: undefined };
  }
  const { [JOB_TENANT_FIELD]: raw, ...rest } = data;
  return { data: rest, scope: parseScope(raw) };
}

/** Whom a stored job is for, to tell an operator; it grants no scope. */
export function tenantOfJob(data: unknown): string | null {
  const scope = isRecord(data) ? data[JOB_TENANT_FIELD] : undefined;
  return isRecord(scope) && typeof scope.tenantId === 'string'
    ? scope.tenantId
    : null;
}

/** Runs one attempt inside its scope; TENANT_REQUIRED when it has none. */
export function runInJobScope<R>(
  scope: JobScope | undefined,
  fn: (tenantId: TenantId | null) => Promise<R>,
): Promise<R> {
  if (!scope) {
    return Promise.reject(
      new AppError('TENANT_REQUIRED', {
        detail: 'The job carries no tenant scope',
      }),
    );
  }
  return scope.scope === 'tenant'
    ? runInTenant(scope.tenantId, () => fn(scope.tenantId))
    : runGlobal(() => fn(null));
}
