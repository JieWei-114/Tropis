import { FLAG_CATALOG, type FlagName } from '../../flags.catalog';
import type { FlagsPort } from '../../flags.port';

/** Everything as the catalog says; nothing can be switched. */
export class DefaultFlagsAdapter implements FlagsPort {
  isOn(flag: FlagName): Promise<boolean> {
    return Promise.resolve(FLAG_CATALOG[flag].fallback);
  }
}
