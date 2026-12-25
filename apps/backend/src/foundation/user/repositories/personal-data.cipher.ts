import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  USER_DATA_KEYS,
  type DataCipher,
  type DataKeyOwner,
  type DataKeysPort,
} from '../../../infrastructure/crypto/data-keys.port';
import { UserLookupKeysRepository } from './user-lookup-keys.repository';
import type { SealedPersonalData } from '../schemas/user.schema';

/** What identifies a person, as the rest of the backend sees it. */
export interface PersonalData {
  name?: string;
  email?: string;
  age?: number;
}

/** An opened key is kept this long, so most reads need no unwrapping. */
const KEY_TTL_MS = 5 * 60_000;
const KEYS_MAX = 10_000;

/** Starts every email fingerprint, which no email address can look like. */
const EMAIL_TAG = 'tag:';

/**
 * Names, emails and ages, encrypted before MongoDB sees them (envelope
 * encryption): each person has a key of their own, kept in their document
 * wrapped by a master key that is not in the database. A stolen dump or
 * backup is then unreadable, and a person whose document loses its key is
 * forgotten in every copy of it that is made later.
 *
 * An email must also be found, and be unique, without reading it: the
 * document holds its fingerprint (DataCipher.tag), made with one key per
 * tenant, so the same address in two tenants cannot be matched up either.
 *
 * The cost is one unwrapping per person read, saved for a few minutes. The
 * search index and the profile cache hold readable values: searching and
 * answering quickly is what they are for, and they are removed with the user.
 */
@Injectable()
export class PersonalDataCipher {
  private readonly logger = createLogger('user');
  private readonly opened = new Map<
    string,
    { until: number; cipher: Promise<DataCipher | null> }
  >();

  constructor(
    @Inject(USER_DATA_KEYS) private readonly keys: DataKeysPort,
    private readonly lookupKeys: UserLookupKeysRepository,
  ) {}

  /** What the document holds as `email`: the same for the same address. */
  async emailTag(tenantId: TenantId, email: string): Promise<string> {
    const cipher = await this.lookupCipher(tenantId);
    return EMAIL_TAG + cipher.tag('email', email.toLowerCase());
  }

  /**
   * The tenant's lookup key as the current master key wraps it, when the
   * previous one had wrapped `wrapped`.
   */
  async rewrappedLookupKey(
    tenantId: TenantId,
    wrapped: string,
  ): Promise<string | undefined> {
    const opened = await this.keys.open(lookupOwnerOf(tenantId), wrapped);
    if (!opened) throw this.unreadable(tenantId);
    return opened.rewrapped;
  }

  /**
   * Seals `data` with the key wrapped in `key`, or with a new one. Only the
   * fields given come back, so a change of one never writes the others.
   */
  async seal(
    tenantId: TenantId,
    userId: string,
    data: PersonalData,
    key?: string,
  ): Promise<SealedPersonalData> {
    let wrapped = key;
    if (!wrapped) {
      const made = await this.keys.create(ownerOf(tenantId, userId));
      wrapped = made.wrapped;
      this.remember(wrapped, Promise.resolve(made.cipher));
    }
    const cipher = await this.cipherOf(tenantId, userId, wrapped);
    const { name, email, age } = data;
    return {
      key: wrapped,
      ...(name !== undefined && { name: cipher.seal('name', name) }),
      ...(email !== undefined && {
        email: cipher.seal('email', email.toLowerCase()),
      }),
      ...(age !== undefined && { age: cipher.seal('age', String(age)) }),
    };
  }

  /**
   * The readable values. `rewrap` is told the key's new wrapping when the
   * master key was rotated since.
   */
  async open(
    tenantId: TenantId,
    userId: string,
    sealed: SealedPersonalData,
    rewrap: (to: string) => Promise<unknown>,
  ): Promise<PersonalData> {
    const cipher = await this.cipherOf(tenantId, userId, sealed.key, rewrap);
    const text = (place: 'name' | 'email' | 'age') => {
      const value = sealed[place];
      if (value === undefined) return undefined;
      const opened = cipher.open(place, value);
      if (opened === null) throw this.unreadable(tenantId, userId);
      return opened;
    };
    const age = text('age');
    return {
      name: text('name'),
      email: text('email'),
      ...(age !== undefined && { age: Number(age) }),
    };
  }

  private async lookupCipher(tenantId: TenantId): Promise<DataCipher> {
    const owner = lookupOwnerOf(tenantId);
    // Remembered by tenant: the wrapping itself has to be read to be known.
    const cipher = await this.remembered(`lookup\0${tenantId}`, async () => {
      let wrapped = await this.lookupKeys.wrappedKey(tenantId);
      if (!wrapped) {
        const made = await this.keys.create(owner);
        wrapped = await this.lookupKeys.keep(tenantId, made.wrapped);
      }
      const from = wrapped;
      return this.unwrap(owner, from, (to) =>
        this.lookupKeys.rewrap(tenantId, from, to),
      );
    });
    if (!cipher) throw this.unreadable(tenantId);
    return cipher;
  }

  private async cipherOf(
    tenantId: TenantId,
    userId: string,
    wrapped: string,
    rewrap?: (to: string) => Promise<unknown>,
  ): Promise<DataCipher> {
    const cipher = await this.remembered(wrapped, () =>
      this.unwrap(ownerOf(tenantId, userId), wrapped, rewrap),
    );
    if (!cipher) throw this.unreadable(tenantId, userId);
    return cipher;
  }

  private async unwrap(
    owner: DataKeyOwner,
    wrapped: string,
    rewrap?: (to: string) => Promise<unknown>,
  ): Promise<DataCipher | null> {
    const opened = await this.keys.open(owner, wrapped);
    if (opened?.rewrapped) await rewrap?.(opened.rewrapped);
    return opened && opened.cipher;
  }

  /** What `make` gave for `id` lately; one failure is not kept. */
  private remembered(
    id: string,
    make: () => Promise<DataCipher | null>,
  ): Promise<DataCipher | null> {
    const hit = this.opened.get(id);
    if (hit && hit.until > Date.now()) return hit.cipher;
    const cipher = make();
    this.remember(id, cipher);
    cipher.then(
      (made) => made ?? this.opened.delete(id),
      () => this.opened.delete(id),
    );
    return cipher;
  }

  private remember(id: string, cipher: Promise<DataCipher | null>): void {
    this.opened.delete(id);
    // A Map keeps the order of insertion: the first is the oldest.
    const [oldest] = this.opened.keys();
    if (this.opened.size >= KEYS_MAX) this.opened.delete(oldest);
    this.opened.set(id, { until: Date.now() + KEY_TTL_MS, cipher });
  }

  /** The master key was rotated twice, lost, or the record was altered. */
  private unreadable(tenantId: TenantId, userId?: string): AppError {
    this.logger.error(
      'personal-data-unreadable',
      'The key of a user record does not open; its name and email cannot be read',
      undefined,
      { 'tenant.id': tenantId, ...(userId && { 'user.id': userId }) },
    );
    return new AppError('INTERNAL', {
      cause: new Error('personal data does not open'),
    });
  }
}

const ownerOf = (tenantId: TenantId, userId: string): DataKeyOwner => ({
  tenantId,
  subject: `user/${userId}`,
});

const lookupOwnerOf = (tenantId: TenantId): DataKeyOwner => ({
  tenantId,
  subject: 'users/lookup',
});
