import { register } from 'prom-client';
import type { OutboxService } from '../../../infrastructure/outbox/outbox.service';
import { consumerHarness } from '../../../infrastructure/messaging/__tests__/consumer-harness';
import type { OlapPort } from '../../../infrastructure/olap/olap.port';
import { PoisonMessageError } from '../../../infrastructure/messaging/messaging.port';
import { toTenantId } from '../../../kernel/keyspace';
import { AuditLogService } from '../audit-log.service';
import {
  AUDIT_LOG_TABLE,
  AUDIT_NOT_STORED_METRIC,
  AUDIT_OUTCOME,
} from '../audit.constants';
import type { IAuditEntry } from '../audit.interface';
import { AuditProcessor } from '../audit.processor';

interface Written {
  aggregateId: string;
  id: string;
  type: string;
  tenantId: string | null;
  data: Record<string, unknown>;
}

const entry: IAuditEntry = {
  action: 'user.update',
  actorUserId: 'user-1',
  tenantId: toTenantId('acme'),
  resource: 'UserAdminRpcController.updateUser',
  target: 'user-2',
  transport: 'rpc',
  outcome: AUDIT_OUTCOME.SUCCESS,
  traceId: 'trace-1',
  timestamp: new Date('2026-01-01T00:00:00Z'),
};

/** The recorder and the writer, with the outbox row handed from one to the other. */
function setup() {
  const rows: Written[] = [];
  const write = jest.fn((row: Written) => {
    rows.push(row);
    return Promise.resolve();
  });
  const service = new AuditLogService({ write } as unknown as OutboxService);
  const olap = {
    insert: jest.fn().mockResolvedValue(undefined),
    insertGlobal: jest.fn().mockResolvedValue(undefined),
  };
  const harness = consumerHarness();
  const processor = new AuditProcessor(
    harness.idempotency,
    olap as unknown as OlapPort,
  );
  void harness.register(processor);
  const deliver = (row: Written) =>
    harness.deliver(
      row.data,
      {
        id: row.id,
        type: row.type,
        ...(row.tenantId ? { tenantid: row.tenantId } : {}),
      },
      row.tenantId,
    );
  return { service, write, rows, olap, harness, deliver };
}

describe('the audit trail', () => {
  it('takes an entry through the outbox to one row of its tenant', async () => {
    const { service, rows, olap, deliver } = setup();

    service.record({ ...entry, outcome: AUDIT_OUTCOME.ERROR, error: 'boom' });
    await deliver(rows[0]);
    await deliver(rows[0]); // redelivered

    expect(olap.insert).toHaveBeenCalledTimes(1);
    expect(olap.insert).toHaveBeenCalledWith('acme', AUDIT_LOG_TABLE, [
      {
        // The same on every delivery: what makes a repeat one entry.
        event_id: rows[0].id,
        timestamp: entry.timestamp.getTime(),
        action: 'user.update',
        actor_user_id: 'user-1',
        caller: '',
        resource: 'UserAdminRpcController.updateUser',
        target: 'user-2',
        transport: 'rpc',
        outcome: 'error',
        error: 'boom',
        trace_id: 'trace-1',
      },
    ]);
  });

  // Reproduces the gap: the insert was fire-and-forget, so an entry made while
  // ClickHouse was down was gone.
  it('writes the entry on the next delivery when ClickHouse was down', async () => {
    const { service, rows, olap, deliver } = setup();
    olap.insert.mockRejectedValueOnce(new Error('ch down'));

    service.record(entry);
    await expect(deliver(rows[0])).rejects.toThrow('ch down');
    await deliver(rows[0]);

    expect(olap.insert).toHaveBeenCalledTimes(2);
  });

  it('writes an entry without a tenant as a platform row', async () => {
    const { service, rows, olap, deliver } = setup();
    service.record({ ...entry, tenantId: undefined });
    await deliver(rows[0]);
    expect(olap.insert).not.toHaveBeenCalled();
    expect(olap.insertGlobal).toHaveBeenCalledWith(AUDIT_LOG_TABLE, [
      expect.objectContaining({ tenant_id: '', action: 'user.update' }),
    ]);
  });

  it('refuses a tenant id it cannot read instead of filing it as a platform row', async () => {
    const { service, rows, olap, harness } = setup();
    service.record(entry);
    await expect(
      harness.deliver(rows[0].data, { tenantid: 'Not A Tenant' }, null),
    ).rejects.toBeInstanceOf(PoisonMessageError);
    expect(olap.insertGlobal).not.toHaveBeenCalled();
  });

  it('gives every entry an aggregate of its own, so none waits for another', () => {
    const { service, rows } = setup();
    service.record(entry);
    service.record(entry);
    expect(rows[0].aggregateId).not.toBe(rows[1].aggregateId);
  });

  it('never fails the caller, and shutdown waits for the writes in flight', async () => {
    const { service, write } = setup();
    let fail!: (err: Error) => void;
    write.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));

    expect(() => service.record(entry)).not.toThrow();
    let stopped = false;
    const stop = service.onModuleDestroy().then(() => (stopped = true));
    await new Promise((r) => setImmediate(r));
    expect(stopped).toBe(false);

    fail(new Error('mongo down'));
    await stop;
    // What the alert fires on.
    const lost = await register.getSingleMetric(AUDIT_NOT_STORED_METRIC)!.get();
    expect(lost.values).toEqual([expect.objectContaining({ value: 1 })]);
  });

  it('fills what an older publisher left out', async () => {
    const { olap, harness } = setup();
    await harness.deliver(
      { action: 'user.update', timestamp: 1 },
      { tenantid: 'acme' },
    );
    expect(olap.insert).toHaveBeenCalledWith('acme', AUDIT_LOG_TABLE, [
      expect.objectContaining({
        caller: '',
        target: '',
        error: '',
        trace_id: '',
      }),
    ]);
  });
});
