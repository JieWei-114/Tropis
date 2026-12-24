import {
  capabilityDisabled,
  CapabilityDisabledError,
  type CapabilityHealth,
} from '../../../capability';
import type { GraphPort } from '../../graph.port';

export class DisabledGraphAdapter implements GraphPort {
  merge(): Promise<boolean> {
    return Promise.reject(new CapabilityDisabledError('graph', 'merge'));
  }

  removeNode(): Promise<void> {
    return Promise.reject(new CapabilityDisabledError('graph', 'removeNode'));
  }

  neighbors(): Promise<string[]> {
    return Promise.reject(new CapabilityDisabledError('graph', 'neighbors'));
  }

  path(): Promise<string[]> {
    return Promise.reject(new CapabilityDisabledError('graph', 'path'));
  }

  mergeNode(): Promise<void> {
    return Promise.reject(new CapabilityDisabledError('graph', 'mergeNode'));
  }

  mergeEdge(): Promise<boolean> {
    return Promise.reject(new CapabilityDisabledError('graph', 'mergeEdge'));
  }

  ensureUniqueNodes(): Promise<void> {
    return Promise.reject(
      new CapabilityDisabledError('graph', 'ensureUniqueNodes'),
    );
  }

  health(): Promise<CapabilityHealth> {
    return Promise.resolve(capabilityDisabled());
  }
}
