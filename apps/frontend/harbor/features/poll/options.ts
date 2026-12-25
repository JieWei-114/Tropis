/**
 * Votes are stored under these names, so a name keeps its meaning: a wish that
 * came true goes (`export` did), and another gets a name of its own.
 */
export const POLL_OPTIONS = [
  'retention',
  'alerts',
  'sources',
  'compare',
] as const;
export type PollOption = (typeof POLL_OPTIONS)[number];
export type PollResult = 'open' | 'done' | 'choose' | 'failed' | 'closed';
