import type { ConfigService } from '@nestjs/config';
import type { TenantId } from '../../../common/keyspace';
import type { TenantDirectory } from '../../../common/tenant/tenant-directory.port';
import { ANONYMIZE_BATCH } from '../constants/user-retention.constants';
import type { UserRepository } from '../repositories/user.repository';
import { UserRetentionService } from '../services/user-retention.service';

describe('UserRetentionService', () => {
  const now = new Date('2026-12-22T04:00:00Z');
  const users = { anonymizeDeleted: jest.fn() };
  const tenants = { listIds: jest.fn() };
  const service = (days?: number) =>
    new UserRetentionService(
      users as unknown as UserRepository,
      tenants as unknown as TenantDirectory,
      { get: () => days } as unknown as ConfigService,
    );

  beforeEach(() => jest.resetAllMocks());

  // Decided default: anonymizing is irreversible, so it runs only where a
  // period has been set on purpose.
  it('touches nothing while DELETED_USER_RETENTION_DAYS is unset', async () => {
    await expect(service(undefined).anonymizeExpired(now)).resolves.toBe(0);
    expect(tenants.listIds).not.toHaveBeenCalled();
    expect(users.anonymizeDeleted).not.toHaveBeenCalled();
  });

  it('works through every tenant, in batches, up to the cutoff', async () => {
    // Arrange
    tenants.listIds.mockResolvedValue(['acme', 'globex'] as TenantId[]);
    users.anonymizeDeleted
      .mockResolvedValueOnce(ANONYMIZE_BATCH) // acme: a full batch, so again
      .mockResolvedValueOnce(3) // acme: the rest
      .mockResolvedValueOnce(0); // globex: none

    // Act
    const total = await service(30).anonymizeExpired(now);

    // Assert
    expect(total).toBe(ANONYMIZE_BATCH + 3);
    const cutoff = new Date('2026-11-22T04:00:00Z');
    expect(users.anonymizeDeleted.mock.calls).toEqual([
      ['acme', cutoff, ANONYMIZE_BATCH],
      ['acme', cutoff, ANONYMIZE_BATCH],
      ['globex', cutoff, ANONYMIZE_BATCH],
    ]);
  });
});
