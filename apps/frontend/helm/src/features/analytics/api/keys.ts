export const analyticsKeys = {
  all: () => ['analytics'] as const,
  stats: () => ['analytics', 'stats'] as const,
  recent: () => ['analytics', 'recent'] as const,
  /** Outside `all`: a refresh of the dashboard must not re-read every page. */
  events: (type: string, user: string) =>
    ['analytics-events', type, user] as const,
  /** Outside `all` as well: it is asked for again by itself. */
  export: (id: string) => ['analytics-export', id] as const,
  /** Every length of the per-minute chart. */
  minutely: () => ['analytics', 'minutely'] as const,
  minutes: (minutes: number) => ['analytics', 'minutely', minutes] as const,
};
