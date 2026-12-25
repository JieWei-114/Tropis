/**
 * The points ledger against a real MongoDB: the parts that only a store
 * proves, which are two writers at once, a history longer than a snapshot, an
 * old format read back, and a person forgotten.
 */
import { randomUUID } from 'crypto';
import { ConfigModule } from '@nestjs/config';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  MongoDBContainer,
  type StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import type { Connection } from 'mongoose';
import { MEMBER_DIRECTORY } from '../../../../src/kernel/auth/member-directory.port';
import { toTenantId } from '../../../../src/kernel/keyspace';
import { LocalDataKeys } from '../../../../src/infrastructure/crypto/adapters/local/local-data-keys.adapter';
import { DATA_KEYS } from '../../../../src/infrastructure/crypto/data-keys.port';
import { PointsErasureProcessor } from '../../../../src/features/points/processors/points-erasure.processor';
import { PointsEventsRepository } from '../../../../src/features/points/repositories/points-events.repository';
import { PointsKeysRepository } from '../../../../src/features/points/repositories/points-keys.repository';
import { PointsSnapshotsRepository } from '../../../../src/features/points/repositories/points-snapshots.repository';
import {
  PointsEventDoc,
  PointsEventSchema,
  PointsKeyDoc,
  PointsKeySchema,
  PointsSnapshotDoc,
  PointsSnapshotSchema,
} from '../../../../src/features/points/schemas/points.schema';
import { PointsErasureService } from '../../../../src/features/points/services/points-erasure.service';
import { PointsLedgerService } from '../../../../src/features/points/services/points-ledger.service';
import { PointsNotesService } from '../../../../src/features/points/services/points-notes.service';
import { describeWithDocker } from '../../../support/docker';

const ACME = toTenantId('acme');
const GLOBEX = toTenantId('globex');
const sealKey = (byte: number) => Buffer.alloc(32, byte).toString('base64url');

jest.setTimeout(240_000);

describeWithDocker('Points ledger (integration)')(
  'Points ledger (integration)',
  () => {
    let mongo: StartedMongoDBContainer;
    let moduleRef: TestingModule;
    let ledger: PointsLedgerService;
    let connection: Connection;
    let userId: string;
    let dataKeys = new LocalDataKeys(sealKey(1));

    beforeAll(async () => {
      mongo = await new MongoDBContainer('mongo:7').start();
      moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ ignoreEnvFile: true }),
          MongooseModule.forRoot(mongo.getConnectionString(), {
            directConnection: true,
          }),
          MongooseModule.forFeature([
            { name: PointsEventDoc.name, schema: PointsEventSchema },
            { name: PointsSnapshotDoc.name, schema: PointsSnapshotSchema },
            { name: PointsKeyDoc.name, schema: PointsKeySchema },
          ]),
        ],
        providers: [
          PointsEventsRepository,
          PointsSnapshotsRepository,
          PointsKeysRepository,
          PointsNotesService,
          PointsLedgerService,
          PointsErasureService,
          PointsErasureProcessor,
          {
            provide: DATA_KEYS,
            useValue: {
              create: (...a: Parameters<LocalDataKeys['create']>) =>
                dataKeys.create(...a),
              open: (...a: Parameters<LocalDataKeys['open']>) =>
                dataKeys.open(...a),
            },
          },
          {
            provide: MEMBER_DIRECTORY,
            useValue: { findMember: () => Promise.resolve({}) },
          },
        ],
      }).compile();
      await moduleRef.init();
      ledger = moduleRef.get(PointsLedgerService);
      connection = moduleRef.get(getConnectionToken());
      await Promise.all(
        Object.values(connection.models).map((m) => m.syncIndexes()),
      );
    });

    afterAll(async () => {
      await moduleRef?.close();
      await mongo?.stop();
    });

    beforeEach(() => {
      userId = randomUUID();
      dataKeys = new LocalDataKeys(sealKey(1));
    });

    const command = (more: object = {}) => ({
      tenantId: ACME,
      userId,
      actorId: 'admin-1',
      ...more,
    });
    const balance = async (at?: Date) =>
      (await ledger.account(ACME, userId, at)).balance;

    it('lets only one of two spends at once take the last points', async () => {
      await ledger.grant(command(), 100, 'reward');
      const results = await Promise.allSettled([
        ledger.spend(command(), 80, 'purchase'),
        ledger.spend(command(), 80, 'purchase'),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(results.find((r) => r.status === 'rejected')).toMatchObject({
        reason: { code: 'FAILED_PRECONDITION' },
      });
      await expect(balance()).resolves.toBe(20);
    });

    it('makes one entry of a request sent twice, even at once', async () => {
      const once = command({ idempotencyKey: 'k1', note: 'hello' });
      const made = await Promise.all([
        ledger.grant(once, 10, 'reward'),
        ledger.grant(once, 10, 'reward'),
      ]);
      expect(made.map((m) => m.event.seq)).toEqual([1, 1]);
      expect(made.map((m) => m.note)).toEqual(['hello', 'hello']);
      await expect(balance()).resolves.toBe(10);
    });

    // Reproduces the gap: a key used again for another amount answered with
    // the first entry, as if the new one had been made.
    it('refuses a request key used again for something else', async () => {
      const once = command({ idempotencyKey: 'k-other' });
      const first = await ledger.grant(once, 40, 'reward');
      await expect(ledger.grant(once, 50, 'reward')).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      await expect(ledger.spend(once, 40, 'reward')).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      const undo = command({ idempotencyKey: 'k-undo' });
      const undone = await ledger.reverse(undo, first.event.seq);
      expect((await ledger.reverse(undo, first.event.seq)).event.seq).toBe(
        undone.event.seq,
      );
    });

    it('answers the same with, without and past snapshots, and page by page', async () => {
      for (let i = 1; i <= 120; i++) {
        await ledger.grant(command(), i, 'reward');
      }
      const snapshots = connection.collection('points_snapshots');
      await expect(snapshots.countDocuments({ userId })).resolves.toBe(2);
      const pages: number[] = [];
      let before: number | undefined;
      do {
        const page = await ledger.entries(ACME, userId, 35, before);
        pages.push(...page.entries.map((e) => e.balance));
        before = page.before;
      } while (before);
      const sums = Array.from(
        { length: 120 },
        (_, i) => ((i + 1) * (i + 2)) / 2,
      );
      expect(pages).toEqual(sums.reverse());
      // One of an older version of the code is passed over, not believed.
      await snapshots.updateMany(
        { userId },
        { $set: { stateVersion: 0, 'state.balance': -1 } },
      );
      await expect(balance()).resolves.toBe(7260);
    });

    it('says what somebody had at a time in the past', async () => {
      await ledger.grant(command(), 50, 'reward');
      const { at } = (await ledger.account(ACME, userId)) as { at: Date };
      await new Promise((r) => setTimeout(r, 5));
      await ledger.spend(command(), 20, 'purchase');
      await expect(balance(at)).resolves.toBe(50);
      await expect(balance(new Date(at.getTime() - 1))).resolves.toBe(0);
      await expect(balance()).resolves.toBe(30);
    });

    it('reads an entry of the first format as one of today', async () => {
      await connection.collection('points_events').insertOne({
        tenantId: ACME,
        userId,
        seq: 1,
        at: new Date(),
        type: 'granted',
        version: 1,
        data: { points: 70 },
        actorId: 'admin-1',
        requestId: 'old',
      });
      await ledger.spend(command(), 30, 'purchase');
      const { entries } = await ledger.entries(ACME, userId, 10);
      expect(entries.map((e) => e.event)).toMatchObject([
        { type: 'spent', points: 30, reason: 'purchase' },
        { type: 'granted', points: 70, reason: 'other' },
      ]);
      await expect(balance()).resolves.toBe(40);
    });

    it('undoes an entry once, and shows which undid which', async () => {
      await ledger.grant(command(), 100, 'reward');
      await ledger.spend(command(), 40, 'purchase');
      const undo = await ledger.reverse(command(), 2);
      expect(undo).toMatchObject({ balance: 100, event: { entry: 2 } });
      await expect(ledger.reverse(command(), 2)).rejects.toMatchObject({
        code: 'FAILED_PRECONDITION',
      });
      const { entries } = await ledger.entries(ACME, userId, 10);
      expect(entries.map((e) => e.undoneBy)).toEqual([undefined, 3, undefined]);
    });

    it('forgets an erased person: no copy of a note can be read, the sums stay', async () => {
      const note = 'Paid back for Mrs Tan';
      await ledger.grant(command({ note }), 100, 'correction');
      const events = connection.collection('points_events');
      const backup = await events.findOne({ userId });
      expect(JSON.stringify(backup)).not.toContain('Tan');
      const read = async () =>
        (await ledger.entries(ACME, userId, 1)).entries[0];
      expect((await read()).note).toBe(note);

      const erased = {
        data: { userId },
        envelope: { type: 'identity.user.erased', subject: userId },
        tenantId: ACME,
      };
      const processor = moduleRef.get(PointsErasureProcessor);
      await processor.handle(erased as never);
      await processor.handle(erased as never); // redelivered

      expect(await read()).toMatchObject({ note: null, balance: 100 });
      await expect(events.findOne({ userId })).resolves.toEqual(backup);
      await expect(
        ledger.grant(command({ note }), 1, 'reward'),
      ).rejects.toMatchObject({ code: 'FAILED_PRECONDITION' });
    });

    // A first note on its way during the erasure made a key that nobody destroyed.
    it('makes no key for a person who was erased without one', async () => {
      const erasure = moduleRef.get(PointsErasureService);
      await erasure.forget(ACME, userId);
      await erasure.forget(ACME, userId); // redelivered
      await expect(
        ledger.grant(command({ note: 'late' }), 1, 'reward'),
      ).rejects.toMatchObject({ code: 'FAILED_PRECONDITION' });
    });

    it('takes a key along to a new master key, so the old one can go', async () => {
      await ledger.grant(command({ note: 'kept' }), 1, 'reward');
      const noteNow = async () =>
        (await ledger.entries(ACME, userId, 1)).entries[0].note;
      dataKeys = new LocalDataKeys(sealKey(2), sealKey(1));
      await expect(noteNow()).resolves.toBe('kept');
      dataKeys = new LocalDataKeys(sealKey(2));
      await expect(noteNow()).resolves.toBe('kept');
    });

    it('keeps the ledgers of two tenants apart', async () => {
      await ledger.grant(command(), 100, 'reward');
      await expect(ledger.account(GLOBEX, userId)).resolves.toMatchObject({
        balance: 0,
      });
    });
  },
);
