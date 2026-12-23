import { Inject, Injectable } from '@nestjs/common';
import { CapabilityHealthIndicator } from '../capability';
import {
  REQUEST_SIGNATURES,
  type RequestSignaturesPort,
} from './request-signatures.port';

/** Whoever holds the keys: this process, or the keys service. */
@Injectable()
export class KeysHealthIndicator extends CapabilityHealthIndicator {
  constructor(@Inject(REQUEST_SIGNATURES) keys: RequestSignaturesPort) {
    super('keys', keys);
  }
}
