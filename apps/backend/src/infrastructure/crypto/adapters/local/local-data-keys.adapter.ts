import { randomBytes } from 'crypto';
import {
  DataCipher,
  type DataKeyOwner,
  type DataKeysPort,
  type OpenedDataKey,
} from '../../data-keys.port';
import { configuredSealer, sealContext, type Sealer } from '../../sealer';

const contextOf = ({ tenantId, subject }: DataKeyOwner) =>
  sealContext('tropis/data-key/v1', tenantId, subject);

/** Wraps data keys in this process, which holds the master key. */
export class LocalDataKeys implements DataKeysPort {
  private readonly sealer: Sealer;

  constructor(current: string, previous?: string, name?: string) {
    this.sealer = configuredSealer(current, previous, name);
  }

  create(owner: DataKeyOwner) {
    const key = randomBytes(32);
    return Promise.resolve({
      cipher: new DataCipher(owner, key),
      wrapped: this.sealer.seal(contextOf(owner), key),
    });
  }

  open(owner: DataKeyOwner, wrapped: string): Promise<OpenedDataKey | null> {
    const opened = this.sealer.open(contextOf(owner), wrapped);
    if (!opened) return Promise.resolve(null);
    return Promise.resolve({
      cipher: new DataCipher(owner, opened.plaintext),
      ...(opened.byPrevious && {
        rewrapped: this.sealer.seal(contextOf(owner), opened.plaintext),
      }),
    });
  }
}
