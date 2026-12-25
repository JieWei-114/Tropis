export const opsKeys = {
  stack: () => ['ops', 'stack'] as const,
  deadMessages: () => ['ops', 'dead-messages'] as const,
  deadJobs: () => ['ops', 'dead-jobs'] as const,
  audit: () => ['ops', 'audit'] as const,
};
