import { Injectable } from '@nestjs/common';
import { CapabilityHealthIndicator } from '../capability';
import { ConsumerRuntime } from './consumer-runtime';

/** Down while a consumer this process started is not subscribed. */
@Injectable()
export class ConsumersHealthIndicator extends CapabilityHealthIndicator {
  constructor(runtime: ConsumerRuntime) {
    super('consumers', runtime);
  }
}
