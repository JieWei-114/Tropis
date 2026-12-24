import { randomBytes } from 'crypto';
import type { TenantId } from '../../../../kernel/keyspace';
import type { IssuedApiKeySecret } from '../../request-signatures.port';
import { configuredSealer, sealContext, type Sealer } from '../../sealer';

const SECRET_PREFIX = 'tropis_sk_';
const USE = 'tropis/api-key/v1';

/**
 * Makes and seals partner API key secrets, as the keys service does
 * (services/rust/keys/src/domain/api_key.rs says why they are sealed and what
 * binds one to its tenant).
 */
export class ApiKeySealer {
  private readonly sealer: Sealer;

  constructor(current: string, previous?: string) {
    this.sealer = configuredSealer(current, previous);
  }

  issue(tenantId: TenantId, keyId: string): IssuedApiKeySecret {
    const secret = SECRET_PREFIX + randomBytes(32).toString('base64url');
    return {
      secret,
      sealedSecret: this.sealer.seal(
        sealContext(USE, tenantId, keyId),
        Buffer.from(secret),
      ),
    };
  }

  /** The secret, or null when it was not sealed for this tenant and key id. */
  open(tenantId: TenantId, keyId: string, sealedSecret: string): string | null {
    const opened = this.sealer.open(
      sealContext(USE, tenantId, keyId),
      sealedSecret,
    );
    return opened && opened.plaintext.toString('utf8');
  }
}
