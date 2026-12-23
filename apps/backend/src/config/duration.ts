const UNITS = { s: 1, m: 60, h: 3_600, d: 86_400 } as const;

/** A whole number and a unit: `90s`, `15m`, `1h`, `1d`. */
export const DURATION_PATTERN = /^[1-9]\d{0,8}[smhd]$/;

export function durationSeconds(value: string): number {
  if (!DURATION_PATTERN.test(value)) {
    throw new Error(`Not a duration such as 15m: ${value}`);
  }
  return Number(value.slice(0, -1)) * UNITS[value.at(-1) as keyof typeof UNITS];
}
