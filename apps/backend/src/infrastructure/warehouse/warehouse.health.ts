import { Inject, Injectable } from '@nestjs/common';
import { CapabilityHealthIndicator } from '../capability';
import { WAREHOUSE, type WarehousePort } from './warehouse.port';

@Injectable()
export class WarehouseHealthIndicator extends CapabilityHealthIndicator {
  constructor(@Inject(WAREHOUSE) warehouse: WarehousePort) {
    super('warehouse', warehouse);
  }
}
