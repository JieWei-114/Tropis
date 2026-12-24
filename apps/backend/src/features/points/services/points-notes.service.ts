import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  DATA_KEYS,
  type DataCipher,
  type DataKeysPort,
} from '../../../infrastructure/crypto/data-keys.port';
import { PointsKeysRepository } from '../repositories/points-keys.repository';

/**
 * The free text of entries, encrypted with a key per person. An entry may
 * never change, so an erased person's text cannot be taken out of it; their
 * key can, and then the text is noise. (A backup made before holds the key
 * too, until it is deleted by age like every backup.)
 */
@Injectable()
export class PointsNotesService {
  private readonly logger = createLogger('points');

  constructor(
    private readonly keys: PointsKeysRepository,
    @Inject(DATA_KEYS) private readonly dataKeys: DataKeysPort,
  ) {}

  /** The cipher to write with; makes the person's key the first time. */
  async toWrite(tenantId: TenantId, userId: string): Promise<DataCipher> {
    let key = await this.keys.findKey(tenantId, userId);
    if (!key) {
      const { wrapped } = await this.dataKeys.create(owner(tenantId, userId));
      // Two first notes at once: both write with the key that was kept.
      key = await this.keys.keep(tenantId, userId, wrapped);
    }
    const cipher = key.wrapped
      ? await this.open(tenantId, userId, key.wrapped)
      : null;
    if (!cipher) {
      throw new AppError('FAILED_PRECONDITION', {
        detail: 'No note can be kept for this person: their key is gone',
      });
    }
    return cipher;
  }

  /** The cipher to read with, or null: erased, or never had a note. */
  async toRead(tenantId: TenantId, userId: string): Promise<DataCipher | null> {
    const key = await this.keys.findKey(tenantId, userId);
    return key?.wrapped ? this.open(tenantId, userId, key.wrapped) : null;
  }

  private async open(
    tenantId: TenantId,
    userId: string,
    wrapped: string,
  ): Promise<DataCipher | null> {
    const opened = await this.dataKeys.open(owner(tenantId, userId), wrapped);
    if (!opened) {
      // Not an erasure, which leaves no wrapped key: the master key was
      // rotated twice, or the record was tampered with.
      this.logger.error(
        'note-key-unreadable',
        'The key of a points ledger does not open; its notes cannot be read',
        undefined,
        { 'tenant.id': tenantId, 'user.id': userId },
      );
      return null;
    }
    if (opened.rewrapped) {
      await this.keys.rewrap(tenantId, userId, wrapped, opened.rewrapped);
    }
    return opened.cipher;
  }
}

const owner = (tenantId: TenantId, userId: string) => ({
  tenantId,
  subject: `points/${userId}`,
});
