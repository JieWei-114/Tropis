import type { ConfigService } from '@nestjs/config';
import type { TenantId } from '../../../kernel/keyspace';
import type { TenantDirectory } from '../../../kernel/tenant/tenant-directory.port';
import { ANONYMIZE_BATCH } from '../constants/user-retention.constants';
import type { UserRepository } from '../repositories/user.repository';
import type { CredentialsService } from '../../identity/services/credentials.service';
import { UserRetentionService } from '../services/user-retention.service';

describe('UserRetentionService', () => {
  const now = new Date('2026-12-22T04:00:00Z');
  const users = { anonymizeDeleted: jest.fn() };
  const credentials = { purge: jest.fn() };
  const tenants = { listIds: jest.fn() };
  const service = (days?: number) =>
    new UserRetentionService(
      users as unknown as UserRepository,
      credentials as unknown as CredentialsService,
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
      ['acme', cutoff, ANONYMIZE_BATCH, expect.any(Function)],
      ['acme', cutoff, ANONYMIZE_BATCH, expect.any(Function)],
      ['globex', cutoff, ANONYMIZE_BATCH, expect.any(Function)],
    ]);

    // Each account's credentials go with it, in its own tenant.
    const calls = users.anonymizeDeleted.mock.calls as unknown[][];
    await (calls[2][3] as (id: string) => Promise<void>)('u9');
    expect(credentials.purge).toHaveBeenCalledWith('globex', 'u9');
  });
});
