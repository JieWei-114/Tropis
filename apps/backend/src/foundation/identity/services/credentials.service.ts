import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  PASSWORD_HASHER,
  type PasswordHasherPort,
} from '../../../infrastructure/crypto/password-hasher.port';
import type { DocumentsTransaction } from '../../../infrastructure/documents/documents.port';
import { PASSWORD_MIN_LENGTH } from '../constants/password.constants';
import type { NewCredentials } from '../interfaces/credentials.interface';
import { CredentialsRepository } from '../repositories/credentials.repository';

/** A well-formed id no account has. */
const NO_ACCOUNT = '000000000000000000000000';

/**
 * How accounts sign in: the one unit that sees a password or its hash.
 * Callers ask questions ("is this the password?") and never receive a hash.
 * Who the account is, its status and its roles are the user unit's.
 *
 * Writes that belong to an account change take that change's transaction, so
 * an account and what it signs in with never disagree.
 */
@Injectable()
export class CredentialsService {
  private readonly logger = createLogger('identity');

  constructor(
    private readonly credentials: CredentialsRepository,
    @Inject(PASSWORD_HASHER) private readonly passwords: PasswordHasherPort,
  ) {}

  /** Throws VALIDATION_FAILED unless the password may be used for an account. */
  assertAcceptable(password: string | undefined): asserts password is string {
    if (password && password.length >= PASSWORD_MIN_LENGTH) return;
    throw AppError.validation([
      {
        field: 'password',
        description: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
      },
    ]);
  }

  /**
   * Hashes a password for create or setPassword. Separate from them because
   * hashing is slow by design: doing it inside the transaction would hold
   * the transaction's locks all that time.
   */
  async prepare(password: string): Promise<{ passwordHash: string }> {
    this.assertAcceptable(password);
    return { passwordHash: await this.passwords.hash(password) };
  }

  create(
    tenantId: TenantId,
    userId: string,
    credentials: NewCredentials,
    tx: DocumentsTransaction,
  ): Promise<void> {
    return this.credentials.create(tenantId, userId, credentials, tx);
  }

  setPassword(
    tenantId: TenantId,
    userId: string,
    { passwordHash }: { passwordHash: string },
    tx: DocumentsTransaction,
  ): Promise<void> {
    return this.credentials.setPasswordHash(tenantId, userId, passwordHash, tx);
  }

  /** False for an account that signs in through a provider only. */
  async hasPassword(tenantId: TenantId, userId: string): Promise<boolean> {
    return (await this.credentials.findPasswordHash(tenantId, userId)) !== null;
  }

  /**
   * Whether this is the account's password. Pass null when there is no such
   * account: the same lookup and hashing are done, so the response time does
   * not tell which accounts exist. A right password whose hash was made with
   * an older algorithm is hashed again, the only moment that is possible.
   */
  async verifyPassword(
    tenantId: TenantId,
    userId: string | null,
    password: string,
  ): Promise<boolean> {
    const stored = await this.credentials.findPasswordHash(
      tenantId,
      userId ?? NO_ACCOUNT,
    );
    const { valid, needsRehash } = await this.passwords.verify(
      password,
      stored,
    );
    if (valid && needsRehash && userId && stored) {
      await this.upgradeHash(tenantId, userId, stored, password);
    }
    return valid;
  }

  findUserIdByProvider(
    tenantId: TenantId,
    provider: string,
    providerId: string,
  ): Promise<string | null> {
    return this.credentials.findUserIdByProvider(
      tenantId,
      provider,
      providerId,
    );
  }

  /** The account was soft-deleted: it signs in no more, and its provider identity is free. */
  markDeleted(
    tenantId: TenantId,
    userId: string,
    tx: DocumentsTransaction,
  ): Promise<void> {
    return this.credentials.markDeleted(tenantId, userId, tx);
  }

  /** Removes them for good, when a deleted account's personal data goes. */
  purge(
    tenantId: TenantId,
    userId: string,
    tx: DocumentsTransaction,
  ): Promise<void> {
    return this.credentials.purge(tenantId, userId, tx);
  }

  /** Best effort: the old hash still works, so a failure waits for the next time. */
  private async upgradeHash(
    tenantId: TenantId,
    userId: string,
    from: string,
    password: string,
  ): Promise<void> {
    try {
      await this.credentials.replacePasswordHash(
        tenantId,
        userId,
        from,
        await this.passwords.hash(password),
      );
      this.logger.info(
        'password-hash-upgraded',
        'Password hash replaced with the current algorithm',
        { 'user.id': userId, tenantId },
      );
    } catch (err) {
      this.logger.warn(
        'password-hash-upgrade-failed',
        'Password hash could not be replaced; the old one still works',
        { 'user.id': userId, tenantId },
        err,
      );
    }
  }
}
