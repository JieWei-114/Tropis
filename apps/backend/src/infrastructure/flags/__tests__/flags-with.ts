import type { FlagName } from '../flags.catalog';
import type { FlagsPort } from '../flags.port';

/** For tests: every flag on, except these. */
export const flagsWithout = (...off: FlagName[]): FlagsPort => ({
  isOn: (flag) => Promise.resolve(!off.includes(flag)),
});
