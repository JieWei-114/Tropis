import { USER_SUBSCRIPTION } from './user.constants';

/**
 * What follows from a user event, each on a subscription of its own: a store
 * that is down holds back only its own effect, a failure replays only that
 * one, and its lag and dead letters say which it is. A new subscription starts
 * at the oldest event the broker still holds, so an effect that moves to one of
 * its own misses nothing that was queued; every effect is safe to repeat.
 */
export const USER_EFFECTS = {
  /** The search index. Keeps the name every effect used to share. */
  'user-search': USER_SUBSCRIPTION,
  /** The similarity vectors. */
  'user-similarity': 'user-similarity-sub',
  /** Drops the cached profile. */
  'user-profile-cache': 'user-profile-cache-sub',
  /** The uploaded pictures, on an erasure only. */
  'user-avatars': 'user-avatars-sub',
  'user-welcome-email': 'user-welcome-email-sub',
  'user-onboarding': 'user-onboarding-sub',
} as const;

export type UserEffect = keyof typeof USER_EFFECTS;

/**
 * The read models of the user store: they can be redone. The first two are
 * effects of this unit; another is written by the unit that owns it, which
 * registers with UserReadModels.
 */
export const REBUILDABLE_PROJECTIONS = [
  'user-search',
  'user-similarity',
  'membership-graph',
] as const;

export type RebuildableProjection = (typeof REBUILDABLE_PROJECTIONS)[number];
