import type { ConfigService } from '@nestjs/config';
import type { TenantId } from '../../../kernel/keyspace';
import type { TenantDirectory } from '../../../kernel/tenant/tenant-directory.port';
import { ANONYMIZE_BATCH } from '../constants/user-retention.constants';
import type { UserRepository } from '../repositories/user.repository';
import type { UserErasureService } from '../services/user-erasure.service';
import { UserRetentionService } from '../services/user-retention.service';

describe('UserRetentionService', () => {
  const now = new Date('2026-12-22T04:00:00Z');
  const users = { idsToErase: jest.fn() };
  const erasure = { erase: jest.fn() };
  const tenants = { listIds: jest.fn() };
  const service = (days?: number) =>
    new UserRetentionService(
      users as unknown as UserRepository,
      erasure as unknown as UserErasureService,
      tenants as unknown as TenantDirectory,
      { get: () => days } as unknown as ConfigService,
    );

  beforeEach(() => jest.resetAllMocks());

  // Decided default: anonymizing is irreversible, so it runs only where a
  // period has been set on purpose.
  it('touches nothing while DELETED_USER_RETENTION_DAYS is unset', async () => {
    await expect(service(undefined).anonymizeExpired({ now })).resolves.toBe(0);
    expect(tenants.listIds).not.toHaveBeenCalled();
    expect(users.idsToErase).not.toHaveBeenCalled();
  });

  it('works through every tenant, in batches, up to the cutoff', async () => {
    // Arrange
    tenants.listIds.mockResolvedValue(['acme', 'globex'] as TenantId[]);
    const full = Array.from({ length: ANONYMIZE_BATCH }, (_, i) => `a${i}`);
    users.idsToErase
      .mockResolvedValueOnce(full) // acme: a full batch, so again
      .mockResolvedValueOnce(['a-last']) // acme: the rest
      .mockResolvedValueOnce(['g1']); // globex

    // Act
    const total = await service(30).anonymizeExpired({ now });

    // Assert
    expect(total).toBe(ANONYMIZE_BATCH + 2);
    const cutoff = new Date('2026-11-22T04:00:00Z');
    expect(users.idsToErase.mock.calls).toEqual([
      ['acme', cutoff, ANONYMIZE_BATCH],
      ['acme', cutoff, ANONYMIZE_BATCH],
      ['globex', cutoff, ANONYMIZE_BATCH],
    ]);
    // Each account in its own tenant.
    expect(erasure.erase).toHaveBeenCalledTimes(ANONYMIZE_BATCH + 2);
    expect(erasure.erase).toHaveBeenCalledWith('acme', 'a-last');
    expect(erasure.erase).toHaveBeenLastCalledWith('globex', 'g1');
  });

  // Reproduces the gap: past its timeout the run went on beside its retry.
  it('stops between two accounts once its job is aborted', async () => {
    const abort = new AbortController();
    tenants.listIds.mockResolvedValue(['acme'] as TenantId[]);
    users.idsToErase.mockResolvedValue(['a1', 'a2']);
    erasure.erase.mockImplementation(() => {
      abort.abort(new Error('timed out'));
      return Promise.resolve();
    });

    await expect(
      service(30).anonymizeExpired({ now, signal: abort.signal }),
    ).rejects.toThrow('timed out');
    expect(erasure.erase).toHaveBeenCalledTimes(1);
  });
});
