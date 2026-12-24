import type { HumanCheckPort } from '../../human-check.port';

/** No challenge: every request passes, as it does without this capability. */
export class DisabledHumanCheckAdapter implements HumanCheckPort {
  verify(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
