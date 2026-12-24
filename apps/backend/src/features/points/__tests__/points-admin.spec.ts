import type { HandlerContext } from '@connectrpc/connect';
import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { EVENT_TYPES } from '@tropis/contracts-events';
import {
  GetPointsAccountRequestSchema,
  GrantPointsRequestSchema,
  ListPointsEntriesRequestSchema,
  ReversePointsEntryRequestSchema,
  SpendPointsRequestSchema,
} from '../../../gen/points/admin/v1/points_admin_pb';
import { LocalDataKeys } from '../../../infrastructure/crypto/adapters/local/local-data-keys.adapter';
import type { MemberDirectory } from '../../../kernel/auth/member-directory.port';
import { toTenantId, type TenantId } from '../../../kernel/keyspace';
import type { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import { consumerHarness } from '../../../infrastructure/messaging/__tests__/consumer-harness';
import { PointsAdminRpcController } from '../controllers/points-admin.rpc.controller';
import type { PointsAccount } from '../domain/points-account';
import { PointsErasureProcessor } from '../processors/points-erasure.processor';
import { PointsEventsRepository } from '../repositories/points-events.repository';
import { PointsKeysRepository } from '../repositories/points-keys.repository';
import type { PointsSnapshotsRepository } from '../repositories/points-snapshots.repository';
import type { Model } from 'mongoose';
import type { PointsEventDoc, PointsKeyDoc } from '../schemas/points.schema';
import { PointsErasureService } from '../services/points-erasure.service';
import { PointsLedgerService } from '../services/points-ledger.service';
import { PointsNotesService } from '../services/points-notes.service';

/**
 * The admin RPCs down to the ledger, with its three collections in memory.
 * What only a store proves (the unique numbers, tenants, erasure) is in
 * test/integration/features/points/.
 */
const ACME = toTenantId('acme');
const ctx = {} as HandlerContext;

function setup() {
  const docs: PointsEventDoc[] = [];
  /** Runs once, between a ledger's read and its write. */
  const race: { before?: () => void } = {};
  const add = (doc: Omit<PointsEventDoc, 'tenantId'>) =>
    docs.push({ ...doc, tenantId: ACME });
  const events: Partial<PointsEventsRepository> = {
    append: (_tenant, doc) => {
      race.before?.();
      race.before = undefined;
      const taken = docs.some((d) => d.seq === doc.seq);
      if (!taken) add(doc);
      return Promise.resolve(!taken);
    },
    range: (_tenant, _user, from, to = Infinity) =>
      Promise.resolve(docs.filter((d) => d.seq >= from && d.seq <= to)),
    lastSeqAt: (_tenant, _user, at) =>
      Promise.resolve(docs.filter((d) => d.at <= at).length),
    findByRequest: (_tenant, _user, id) =>
      Promise.resolve(docs.find((d) => d.requestId === id) ?? null),
  };
  const save = jest.fn((_t: TenantId, _u: string, _a: PointsAccount) =>
    Promise.resolve(),
  );
  const snapshots = { latest: () => Promise.resolve(null), save };
  let wrapped: string | undefined;
  const keys: Partial<PointsKeysRepository> = {
    findKey: (tenantId, userId) =>
      Promise.resolve(wrapped ? { tenantId, userId, wrapped } : null),
    keep: (tenantId, userId, made) =>
      Promise.resolve({ tenantId, userId, wrapped: (wrapped ??= made) }),
    destroy: () => {
      wrapped = undefined;
      return Promise.resolve(true);
    },
  };
  const members = {
    findMember: (_tenant: TenantId, id: string) =>
      Promise.resolve(id === 'nobody' ? null : {}),
  } as unknown as MemberDirectory;
  const seal = new LocalDataKeys(Buffer.alloc(32, 1).toString('base64url'));
  const controller = new PointsAdminRpcController(
    new PointsLedgerService(
      events as PointsEventsRepository,
      snapshots as unknown as PointsSnapshotsRepository,
      new PointsNotesService(keys as PointsKeysRepository, seal),
      members,
    ),
    {
      caller: () => ({ tenantId: ACME, sub: 'admin-1' }),
    } as unknown as RpcAuthzService,
  );
  const erase = async () => {
    const h = consumerHarness();
    void h.register(
      new PointsErasureProcessor(
        new PointsErasureService(keys as PointsKeysRepository),
      ),
    );
    await h.deliver({ userId: 'u1' }, { type: EVENT_TYPES.USER_ERASED });
  };
  const grant = (points: number, more: object = {}) =>
    controller.grantPoints(
      create(GrantPointsRequestSchema, {
        userId: 'u1',
        points,
        reason: 'reward',
        ...more,
      }),
      ctx,
    );
  const spend = (points: number) =>
    controller.spendPoints(
      create(SpendPointsRequestSchema, {
        userId: 'u1',
        points,
        reason: 'purchase',
      }),
      ctx,
    );
  const list = (more: object = {}) =>
    controller.listPointsEntries(
      create(ListPointsEntriesRequestSchema, { userId: 'u1', ...more }),
      ctx,
    );
  return { controller, docs, race, add, save, erase, grant, spend, list };
}

describe('Points admin RPCs', () => {
  it('answers a list with balances, notes and what undid what', async () => {
    const { controller, docs, grant, spend, list } = setup();
    await grant(100, { note: ' Welcome ' });
    await spend(30);
    await controller.reversePointsEntry(
      create(ReversePointsEntryRequestSchema, { userId: 'u1', number: 2 }),
      ctx,
    );

    const first = await list({ pageSize: 2 });
    const second = await list({ pageSize: 2, pageToken: first.nextPageToken });

    expect(first.entries).toMatchObject([
      { number: 3, change: 30, balance: 100, undoes: 2, reason: '' },
      { number: 2, change: -30, balance: 70, undoneBy: 3 },
    ]);
    expect(second).toMatchObject({
      entries: [{ number: 1, note: 'Welcome', createdBy: 'admin-1' }],
      nextPageToken: '',
    });
    expect(docs[0].sealedNote).not.toContain('Welcome');
  });

  it('decides again when somebody else took the last points first', async () => {
    const { race, add, docs, grant, spend } = setup();
    await grant(100);
    race.before = () =>
      add({ ...docs[0], seq: 2, type: 'spent', requestId: 'the other one' });

    await expect(spend(100)).rejects.toMatchObject({
      code: 'FAILED_PRECONDITION',
      message: expect.stringContaining('the balance is 0') as string,
    });
    expect(docs).toHaveLength(2);
  });

  it('makes one entry of a request sent twice', async () => {
    const { docs, grant } = setup();

    const once = await grant(100, { idempotencyKey: 'k1' });
    const twice = await grant(100, { idempotencyKey: 'k1' });

    expect(twice).toEqual(once);
    expect(docs).toHaveLength(1);
  });

  it('makes the entry even when its snapshot cannot be saved', async () => {
    const { save, grant } = setup();
    save.mockRejectedValue(new Error('down'));

    for (let i = 0; i < 49; i++) await grant(1);

    await expect(grant(1)).resolves.toMatchObject({ number: 50, balance: 50 });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('answers what somebody had at a moment of the past', async () => {
    const { controller, docs, grant } = setup();
    await grant(100);
    await grant(50);
    docs[0].at = new Date('2026-01-05T10:00:00Z');
    const balanceAt = async (at?: string) =>
      (
        await controller.getPointsAccount(
          create(GetPointsAccountRequestSchema, {
            userId: 'u1',
            at: at ? timestampFromDate(new Date(at)) : undefined,
          }),
          ctx,
        )
      ).balance;

    await expect(balanceAt('2026-01-05T09:59:59Z')).resolves.toBe(0);
    await expect(balanceAt('2026-01-05T10:00:00Z')).resolves.toBe(100);
    await expect(balanceAt()).resolves.toBe(150);
  });

  it('keeps the amounts of an erased person, and says the note is gone', async () => {
    const { erase, grant, list } = setup();
    await grant(100, { note: 'Welcome' });

    await erase();

    expect((await list()).entries).toMatchObject([
      { change: 100, balance: 100, note: '', noteErased: true },
    ]);
  });

  it('refuses a person who is not there and a page token it never gave', async () => {
    const { grant, list } = setup();

    await expect(grant(1, { userId: 'nobody' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(list({ pageToken: 'x' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});

describe('PointsEventsRepository', () => {
  it('tells a number that was taken from a store that failed', async () => {
    const insert = jest.fn();
    const model = { create: insert };
    const repository = new PointsEventsRepository(
      model as unknown as Model<PointsEventDoc>,
    );
    const doc = {} as PointsEventDoc;

    insert.mockRejectedValueOnce(Object.assign(new Error(), { code: 11000 }));
    await expect(repository.append(ACME, doc)).resolves.toBe(false);
    insert.mockRejectedValueOnce(new Error('not primary'));
    await expect(repository.append(ACME, doc)).rejects.toThrow('not primary');
  });
});

describe('PointsKeysRepository', () => {
  it('answers the key that was kept first when two are made at once', async () => {
    const first = { wrapped: 'first' };
    const model = {
      create: jest
        .fn()
        .mockRejectedValue(Object.assign(new Error(), { code: 11000 })),
      findOne: () => ({ lean: () => ({ exec: () => Promise.resolve(first) }) }),
    };
    const repository = new PointsKeysRepository(
      model as unknown as Model<PointsKeyDoc>,
    );

    await expect(repository.keep(ACME, 'u1', 'second')).resolves.toBe(first);
  });
});
