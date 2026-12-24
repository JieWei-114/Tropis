export const analyticsKeys = {
  all: () => ['analytics'] as const,
  stats: () => ['analytics', 'stats'] as const,
  recent: () => ['analytics', 'recent'] as const,
  /** Every length of the per-minute chart. */
  minutely: () => ['analytics', 'minutely'] as const,
  minutes: (minutes: number) => ['analytics', 'minutely', minutes] as const,
};
