import { timingSafeEqual } from 'crypto';
import { AppError } from '../../../../kernel/errors';
import type { TenantId } from '../../../../kernel/keyspace';
import { capabilityUp, type CapabilityHealth } from '../../../capability';
import type {
  IssuedApiKeySecret,
  RequestSignaturesPort,
  SignedRequest,
  SigningKeyRef,
} from '../../request-signatures.port';
import {
  buildCanonicalString,
  computeSignature,
} from '../../signature.canonical';
import { ApiKeySealer } from './api-key-sealer';

/** Checks signatures in this process, which holds API_KEY_SEAL_KEY. */
export class LocalRequestSignatures implements RequestSignaturesPort {
  private readonly sealer: ApiKeySealer;

  constructor(sealKey: string, previousSealKey?: string) {
    this.sealer = new ApiKeySealer(sealKey, previousSealKey);
  }

  issueSecret(tenantId: TenantId, keyId: string): Promise<IssuedApiKeySecret> {
    return Promise.resolve(this.sealer.issue(tenantId, keyId));
  }

  // async, so a refusal is a rejection like the native adapter's.
  // eslint-disable-next-line @typescript-eslint/require-await
  async verify(
    request: SignedRequest,
    signature: string,
    key: SigningKeyRef,
  ): Promise<void> {
    const secret = this.sealer.open(
      key.tenantId,
      request.keyId,
      key.sealedSecret,
    );
    if (secret === null) {
      throw new AppError('API_KEY_UNKNOWN', {
        detail: 'The secret of this API key cannot be opened',
      });
    }
    const expected = Buffer.from(
      computeSignature(
        secret,
        buildCanonicalString(
          request.method,
          request.path,
          request.timestamp,
          request.nonce,
          request.body,
        ),
      ),
    );
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new AppError('SIGNATURE_INVALID', {
        detail: 'Signature verification failed',
      });
    }
  }

  health(): Promise<CapabilityHealth> {
    return Promise.resolve(capabilityUp('local'));
  }
}
