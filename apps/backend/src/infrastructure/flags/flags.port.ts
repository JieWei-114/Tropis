import { AppError } from '../../kernel/errors';
import type { TenantId } from '../../kernel/keyspace';
import { SHOWN_FLAGS, type FlagName } from './flags.catalog';

/**
 * Feature flags: whether a part of the system is on, asked at the moment it is
 * used, so that switching it needs no deploy and no restart.
 */
export const FLAGS = Symbol('FLAGS');

/** Whom it is asked for: a flag can be off for one tenant alone. */
export interface FlagSubject {
  tenantId: TenantId;
}

export interface FlagsPort {
  /**
   * Never rejects: when the flags cannot be read the answer is the catalog's
   * fallback, because a switch that is broken must not break what it guards.
   */
  isOn(flag: FlagName, subject: FlagSubject): Promise<boolean>;
}

export const FLAGS_ADAPTERS = ['flagd', 'defaults'] as const;
export type FlagsAdapterName = (typeof FLAGS_ADAPTERS)[number];

/** Those a client is told of that are off for its tenant. */
export async function shownFeaturesOff(
  flags: FlagsPort,
  tenantId: TenantId,
): Promise<FlagName[]> {
  const on = await Promise.all(
    SHOWN_FLAGS.map((flag) => flags.isOn(flag, { tenantId })),
  );
  return SHOWN_FLAGS.filter((_, i) => !on[i]);
}

/** Refuses with FEATURE_OFF while the flag is off. */
export async function assertFeatureOn(
  flags: FlagsPort,
  flag: FlagName,
  tenantId: TenantId,
): Promise<void> {
  if (await flags.isOn(flag, { tenantId })) return;
  throw new AppError('FEATURE_OFF', {
    detail: `${flag} is switched off`,
    metadata: { flag },
  });
}
