import { createHmac, hkdfSync } from 'crypto';
import type { TenantId } from '../../kernel/keyspace';
import { Sealer, sealContext } from './sealer';

/**
 * Envelope encryption: data of one person is encrypted with a key of that
 * person's own, and the key is stored next to it wrapped (encrypted) by a
 * master key that never leaves its holder (KEYS_ADAPTER).
 *
 * What it is for is forgetting. Some records may not change, such as a ledger
 * or an event log. Delete the person's wrapped key and what it encrypted is
 * noise wherever it was copied (crypto-shredding), while the rest of each
 * record still adds up. A backup that holds the wrapped key too forgets when
 * it is deleted. Data that can simply be deleted needs none of this.
 */
export const DATA_KEYS = Symbol('DATA_KEYS');

/**
 * The same, for the records of users (foundation/user), wrapped by a master
 * key of their own (USER_DATA_KEY): every role that reads users holds it, and
 * it opens nothing the admin role keeps under DATA_KEYS.
 */
export const USER_DATA_KEYS = Symbol('USER_DATA_KEYS');

/** Whose data, and which: a wrapped key opens for no other. */
export interface DataKeyOwner {
  tenantId: TenantId;
  /** `<unit>/<user id>`, so two units never share a person's key. */
  subject: string;
}

/** Encrypts with one person's key. The key itself is never handed out. */
export class DataCipher {
  private readonly sealer: Sealer;
  private readonly tagKey: Buffer;

  constructor(
    private readonly owner: DataKeyOwner,
    key: Uint8Array,
  ) {
    this.sealer = new Sealer(Buffer.from(key));
    // One key per use, both derived from the same secret.
    this.tagKey = Buffer.from(
      hkdfSync('sha256', key, '', 'tropis/data-tag/v1', 32),
    );
  }

  /** `place` is where the text is kept: it reads back from there only. */
  seal(place: string, text: string): string {
    return this.sealer.seal(this.context(place), Buffer.from(text));
  }

  /** Null when it was sealed with another key or for another place. */
  open(place: string, sealed: string): string | null {
    const opened = this.sealer.open(this.context(place), sealed);
    return opened && opened.plaintext.toString('utf8');
  }

  /**
   * A fingerprint of `text`, always the same for the same text, so a store can
   * look up what it cannot read (a "blind index"). Sealing cannot serve for
   * that: it gives another result each time. A plain hash could, but anyone
   * could then test a list of guesses against it.
   */
  tag(place: string, text: string): string {
    return createHmac('sha256', this.tagKey)
      .update(`${this.context(place)}\0${text}`)
      .digest('hex');
  }

  private context(place: string): string {
    const { tenantId, subject } = this.owner;
    return sealContext('tropis/data/v1', tenantId, `${subject}\0${place}`);
  }
}

export interface OpenedDataKey {
  cipher: DataCipher;
  /**
   * The same key wrapped by the current master key, when the one before the
   * last rotation had wrapped it: store it in place of the old one.
   */
  rewrapped?: string;
}

export interface DataKeysPort {
  create(owner: DataKeyOwner): Promise<{ cipher: DataCipher; wrapped: string }>;
  /** Null when `wrapped` was not made for this owner, or by a key long gone. */
  open(owner: DataKeyOwner, wrapped: string): Promise<OpenedDataKey | null>;
}
