import {
  capabilityDisabled,
  CapabilityDisabledError,
  type CapabilityHealth,
} from '../../../capability';
import type { RateLimitPort, RateLimitResult } from '../../ratelimit.port';

export class DisabledRateLimitAdapter implements RateLimitPort {
  hit(): Promise<RateLimitResult> {
    return Promise.reject(new CapabilityDisabledError('ratelimit', 'hit'));
  }

  giveBack(): Promise<void> {
    return Promise.reject(new CapabilityDisabledError('ratelimit', 'giveBack'));
  }

  reset(): Promise<void> {
    return Promise.reject(new CapabilityDisabledError('ratelimit', 'reset'));
  }

  health(): Promise<CapabilityHealth> {
    return Promise.resolve(capabilityDisabled());
  }
}
