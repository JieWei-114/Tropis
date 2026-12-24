/**
 * Outbox integration test — real MongoDB (mongo:7 single-node replica set,
 * required for multi-document transactions): a domain write and its outbox
 * row (with its event attributes) commit in one transaction, and a failure
 * rolls both back. The aggregate is test-local, so the foundation suite
 * depends on no product feature. What the relay guarantees is the outbox
 * conformance suite (test/conformance/outbox.conformance.spec.ts).
 */
import { Test, TestingModule } from '@nestjs/testing';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Schema, type Connection, type Model } from 'mongoose';
import {
  DOCUMENTS,
  type DocumentsPort,
} from '../../src/infrastructure/documents/documents.port';
import { sessionOf } from '../../src/infrastructure/documents/transaction';
import { MongooseDocumentsAdapter } from '../../src/infrastructure/documents/adapters/mongoose/mongoose-documents.adapter';
import {
  MongoDBContainer,
  StartedMongoDBContainer,
} from '@testcontainers/mongodb';
import { OutboxService } from '../../src/infrastructure/outbox/outbox.service';
import {
  Outbox,
  OutboxDocument,
  OutboxHead,
  OutboxHeadDocument,
  OutboxHeadSchema,
  OutboxSchema,
  OutboxStatus,
} from '../../src/infrastructure/outbox/outbox.schema';
import { describeWithDocker } from '../support/docker';

jest.setTimeout(240_000);

const PROBE_TOPIC = 'probe-events';
const PROBE_RECORDED = 'probe.record.recorded';

interface ProbeRecord {
  recordId: string;
  tenantId: string;
  label: string;
}

const ProbeRecordSchema = new Schema<ProbeRecord>(
  {
    recordId: { type: String, required: true },
    tenantId: { type: String, required: true },
    label: { type: String, required: true },
  },
  { collection: 'outbox_probe_records', versionKey: false },
);

describeWithDocker('Outbox (integration)')('Outbox (integration)', () => {
  let mongo: StartedMongoDBContainer;
  let moduleRef: TestingModule;
  let documents: DocumentsPort;
  let outboxService: OutboxService;
  let outboxModel: Model<OutboxDocument>;
  let headModel: Model<OutboxHeadDocument>;
  let probeModel: Model<ProbeRecord>;

  beforeAll(async () => {
    mongo = await new MongoDBContainer('mongo:7').start();

    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongo.getConnectionString(), {
          directConnection: true,
        }),
        MongooseModule.forFeature([
          { name: Outbox.name, schema: OutboxSchema },
          { name: OutboxHead.name, schema: OutboxHeadSchema },
          { name: 'ProbeRecord', schema: ProbeRecordSchema },
        ]),
      ],
      providers: [
        OutboxService,
        {
          provide: DOCUMENTS,
          inject: [getConnectionToken()],
          useFactory: (connection: Connection) =>
            new MongooseDocumentsAdapter(connection),
        },
      ],
    }).compile();

    await moduleRef.init();

    documents = moduleRef.get(DOCUMENTS);
    outboxService = moduleRef.get(OutboxService);
    outboxModel = moduleRef.get(getModelToken(Outbox.name));
    headModel = moduleRef.get(getModelToken(OutboxHead.name));
    await headModel.syncIndexes();
    probeModel = moduleRef.get(getModelToken('ProbeRecord'));
    await outboxModel.syncIndexes();
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      outboxModel.deleteMany({}),
      headModel.deleteMany({}),
      probeModel.deleteMany({}),
    ]);
    jest.restoreAllMocks();
  });

  const record = (label: string) => {
    const recordId = randomUUID();
    return documents.withTransaction(async (tx) => {
      await probeModel.create([{ recordId, tenantId: 'acme', label }], {
        session: sessionOf(tx),
      });
      await outboxService.write(
        {
          topic: PROBE_TOPIC,
          aggregateId: recordId,
          id: recordId,
          type: PROBE_RECORDED,
          tenantId: 'acme',
          data: { recordId, label, tenantId: 'acme' },
        },
        tx,
      );
      return recordId;
    });
  };

  // Reproduces the gap: a relay that had lost its lease put a head back that
  // another had retired, and one of a dead row holds the aggregate for good.
  it('settles only the head it read', async () => {
    const id = await record('home');
    const row = await outboxService.headOf(id);
    const headOf = jest
      .spyOn(outboxService, 'headOf')
      .mockImplementationOnce(async () => {
        await outboxService.markDispatched(row!._id.toString());
        await headModel.deleteOne({ _id: id });
        return row; // read before the other relay published it
      });

    await outboxService.settleHead(id);

    expect(headOf).toHaveBeenCalled();
    expect(await headModel.findById(id)).toBeNull();
  });

  // Reproduces the gap: a head put back started counting at 0, so the next
  // event of its aggregate went out before the ones that were waiting.
  it('puts back a lost head without breaking the order', async () => {
    const write = (n: number) =>
      outboxService.write({
        topic: PROBE_TOPIC,
        aggregateId: 'lost',
        type: PROBE_RECORDED,
        tenantId: 'acme',
        data: { n },
      });
    await write(1);
    await write(2);
    await headModel.deleteMany({});

    await expect(outboxService.repairHeads()).resolves.toBe(1);
    await write(3);

    const rows = await outboxModel.find({}).sort({ seq: 1 }).lean();
    expect(rows.map((row) => row.payload.n)).toEqual([1, 2, 3]);
  });

  it('brings forward only the heads whose first open row is due', async () => {
    const later = new Date(Date.now() + 3_600_000);
    const row = (aggregateId: string, seq: number, nextAttemptAt: Date) => ({
      aggregateId,
      seq,
      topic: PROBE_TOPIC,
      status: OutboxStatus.FAILED,
      nextAttemptAt,
      event: {
        id: randomUUID(),
        type: PROBE_RECORDED,
        time: new Date(),
        schemaVersion: '1',
      },
    });
    await outboxModel.create([
      row('due', 1, new Date(0)),
      row('due', 2, later),
      row('waiting', 1, later),
      row('waiting', 2, new Date(0)),
    ]);
    await headModel.create(
      ['due', 'waiting', 'done'].map((_id) => ({ _id, dueAt: later, v: 2 })),
    );

    await expect(outboxService.repairHeads()).resolves.toBe(2);

    await expect(outboxService.dueAggregates(10)).resolves.toEqual(
      expect.arrayContaining(['due', 'done']),
    );
    const waiting = await headModel.findById('waiting').lean();
    expect(waiting?.dueAt).toEqual(later);
  });

  it('writes the domain record and outbox row atomically in one transaction', async () => {
    const recordId = await record('home');

    const records = await probeModel.find({ tenantId: 'acme' }).exec();
    const rows = await outboxModel.find().exec();

    expect(records).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(rows[0].aggregateId).toBe(recordId);
    expect(rows[0].topic).toBe(PROBE_TOPIC);
    expect(rows[0].status).toBe(OutboxStatus.PENDING);
    expect(rows[0].event).toMatchObject({
      id: recordId,
      type: PROBE_RECORDED,
      tenantId: 'acme',
      schemaVersion: '1',
    });
    expect(rows[0].payload.label).toBe('home');
  });

  it('rolls back the domain record when the outbox write fails (atomicity)', async () => {
    jest
      .spyOn(outboxService, 'write')
      .mockRejectedValueOnce(new Error('outbox write boom'));

    await expect(record('home')).rejects.toThrow('outbox write boom');

    expect(await probeModel.countDocuments().exec()).toBe(0);
    expect(await outboxModel.countDocuments().exec()).toBe(0);
  });
});
