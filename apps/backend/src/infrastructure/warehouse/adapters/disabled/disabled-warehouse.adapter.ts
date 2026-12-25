import {
  capabilityDisabled,
  CapabilityDisabledError,
  type CapabilityHealth,
} from '../../../capability';
import type { WarehousePort } from '../../warehouse.port';

export class DisabledWarehouseAdapter implements WarehousePort {
  read(): Promise<never> {
    return Promise.reject(new CapabilityDisabledError('warehouse', 'read'));
  }

  health(): Promise<CapabilityHealth> {
    return Promise.resolve(capabilityDisabled());
  }
}
