/**
 * Every feature flag there is. All of them are kill switches today: `on` in
 * normal operation, turned off when what they guard harms the rest, in seconds
 * and without a deploy (docs/runbooks.md#turning-a-feature-off).
 *
 * A flag is a branch that nobody tests both ways for long, so each has an
 * owner, and one that is not meant to stay (a gradual rollout) has the day it
 * must be gone by: after it, the test of this file fails.
 */
export interface FlagDefinition {
  /** What a caller gets while nothing else can be read. */
  readonly fallback: boolean;
  readonly owner: string;
  /** What stops when it is off, and what users see then. */
  readonly off: string;
  /**
   * A signed-in client may know that it is off (GetCurrentUser), so it hides
   * what would only be refused. The server refuses all the same.
   */
  readonly shown?: true;
  /** YYYY-MM-DD, for a flag that is not permanent. */
  readonly expires?: string;
}

export const FLAG_CATALOG = {
  'sign-up': {
    fallback: true,
    owner: 'identity',
    off: 'Nobody can create an account themselves, by form or by first OAuth sign-in. Existing users sign in as always.',
  },
  'tracking-ingest': {
    fallback: true,
    owner: 'analytics',
    off: 'Behaviour events are refused and lost, from browsers and partners. Nothing else depends on them.',
  },
  'similar-users': {
    fallback: true,
    owner: 'user-directory',
    off: 'The console shows neither similar people nor their map.',
    shown: true,
  },
  'event-stream': {
    fallback: true,
    owner: 'realtime',
    off: 'No new event stream opens; the console polls instead. Open streams last until they are renewed.',
  },
} as const satisfies Record<string, FlagDefinition>;

export type FlagName = keyof typeof FLAG_CATALOG;

/** The flags a signed-in client is told of. */
export const SHOWN_FLAGS = (Object.keys(FLAG_CATALOG) as FlagName[]).filter(
  (flag) => (FLAG_CATALOG[flag] as FlagDefinition).shown,
);
