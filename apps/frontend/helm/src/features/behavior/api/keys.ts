export const behaviorKeys = {
  all: () => ['tracking'] as const,
  insights: (days: number) => ['tracking', 'insights', days] as const,
};
