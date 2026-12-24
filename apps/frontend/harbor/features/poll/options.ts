export const POLL_OPTIONS = [
  'retention',
  'alerts',
  'export',
  'compare',
] as const;
export type PollOption = (typeof POLL_OPTIONS)[number];
export type PollResult = 'open' | 'done' | 'choose' | 'failed' | 'closed';
