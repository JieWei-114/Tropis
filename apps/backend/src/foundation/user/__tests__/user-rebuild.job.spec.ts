import {
  CapabilityDisabledError,
  classifyFailure,
} from '../../../infrastructure/capability';
import { toTenantId } from '../../../kernel/keyspace';
import { REBUILD_PAGE_SIZE } from '../constants/user-rebuild.constants';
import { UserRebuildJob } from '../processors/user-rebuild.job';
import { UserProjectionService } from '../services/user-projection.service';
import { UserReadModels } from '../services/user-read-models.service';
import {
  UserRebuildService,
  type RebuildPage,
} from '../services/user-rebuild.service';

const TENANT = toTenantId('acme');
const pad = (n: number) => String(n).padStart(4, '0');

function setup(userCount: number) {
  const ids = Array.from({ length: userCount }, (_, i) => pad(i));
  const users = {
    idsAfter: jest.fn((_t: string, after: string | undefined, limit: number) =>
      Promise.resolve(
        ids.filter((id) => after === undefined || id > after).slice(0, limit),
      ),
    ),
    findById: jest.fn(() =>
      Promise.resolve<unknown>({ updatedAt: new Date(1) }),
    ),
  };
  // The real walk over the users, with the write to the store faked.
  const none = {} as never;
  const publish = jest.fn().mockResolvedValue(undefined);
  const projection = new UserProjectionService(
    users as never,
    { publish } as never,
    none,
    none,
    none,
    none,
    none,
    new UserReadModels(),
  );
  const apply = jest.spyOn(projection, 'apply').mockResolvedValue(undefined);
  const enqueued: { tenant: string; data: RebuildPage; jobId: string }[] = [];
  const jobs = {
    enqueue: jest.fn(
      (
        tenant: string,
        _q: string,
        _n: string,
        data: RebuildPage,
        o: { jobId: string },
      ) => {
        enqueued.push({ tenant, data, jobId: o.jobId });
        return Promise.resolve({ id: o.jobId });
      },
    ),
  };
  const release = jest.fn().mockResolvedValue(true);
  const lock = { acquire: jest.fn().mockResolvedValue({ release }) };
  const rebuilds = new UserRebuildService(
    jobs as never,
    { listIds: () => Promise.resolve(['globex', TENANT]) } as never,
  );
  const job = new UserRebuildJob(projection, rebuilds, lock as never);
  const run = (data: RebuildPage, tenantId: string = TENANT) =>
    job.process({ data, tenantId } as never);
  return { rebuilds, publish, ids, users, apply, enqueued, lock, release, run };
}

const FIRST: RebuildPage = { projection: 'user-search', run: 'r1' };

describe('UserRebuildJob', () => {
  // Reproduces the gap: an event stored the newer state, or removed the user,
  // between this job's read and its write, and the older state stayed for good.
  it('writes a user again who changed or went while being written', async () => {
    const { users, apply, run } = setup(1);
    users.findById
      .mockResolvedValueOnce({ updatedAt: new Date(1) })
      .mockResolvedValueOnce({ updatedAt: new Date(2) })
      .mockResolvedValue(null);

    await run(FIRST);

    expect(apply).toHaveBeenCalledTimes(3); // as read, as changed, as gone
  });

  it('walks every user once, a page per job', async () => {
    const { ids, apply, enqueued, release, run } = setup(REBUILD_PAGE_SIZE + 3);

    await run(FIRST);
    await run(enqueued[0].data);

    expect(enqueued).toHaveLength(1); // the short page is the last
    expect(apply.mock.calls.map((c: unknown[]) => c[3]).sort()).toEqual(ids);
    expect(apply).toHaveBeenCalledWith(
      'user-search',
      'identity.user.updated',
      TENANT,
      ids[0],
    );
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('queues the next page under the same id when a page is repeated', async () => {
    const { enqueued, run } = setup(REBUILD_PAGE_SIZE + 1);
    await run(FIRST);
    await run(FIRST);
    expect(enqueued[1].jobId).toBe(enqueued[0].jobId);
  });

  it('does not go on past a page that failed, and frees the lease', async () => {
    const { apply, enqueued, release, run } = setup(REBUILD_PAGE_SIZE + 1);
    apply.mockRejectedValueOnce(new Error('search down'));
    await expect(run(FIRST)).rejects.toThrow('search down');
    expect(enqueued).toEqual([]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('waits its turn, without spending an attempt, while another run has the tenant', async () => {
    const { lock, apply, run } = setup(1);
    lock.acquire.mockResolvedValue(null);
    const err: unknown = await run(FIRST).catch((e: unknown) => e);
    expect(classifyFailure(err)).toBe('infra');
    expect(apply).not.toHaveBeenCalled();
  });

  it('runs without a lease when locks are switched off', async () => {
    const { lock, apply, run } = setup(1);
    lock.acquire.mockRejectedValue(new CapabilityDisabledError('lock'));
    await run(FIRST);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  // Queries move to a new index mapping when the last tenant is written: a
  // tenant left out would have no search results at all.
  it('goes from tenant to tenant and publishes the index after the last', async () => {
    const { rebuilds, publish, enqueued, run } = setup(1);

    await rebuilds.start('user-search');
    await run(enqueued[0].data, enqueued[0].tenant);
    expect(publish).not.toHaveBeenCalled();
    await run(enqueued[1].data, enqueued[1].tenant);

    expect(enqueued.map((e) => e.tenant)).toEqual([TENANT, 'globex']);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['of one tenant', {}],
    ['that began under another mapping version', { allOf: 0 }],
  ])('does not publish a run %s', async (_what, page) => {
    const { publish, run } = setup(1);
    await run({ ...FIRST, ...page }, 'globex');
    expect(publish).not.toHaveBeenCalled();
  });
});
