/**
 * Operator actions on DEAD outbox events, over OpsAdminService. A dead event
 * spent its publish attempts and blocks the later events of its aggregate
 * until it is redriven or skipped:
 *
 *   list                      oldest first
 *   redrive ID=<event id>     back in line with a fresh attempt budget
 *   redrive AGGREGATE=<id>    every dead event of the aggregate
 *   skip ID=<event id>        never published; the aggregate's later events
 *   skip AGGREGATE=<id>       flow again
 *
 * Run: `make outbox-dead`, `make outbox-redrive ID=...`, `make outbox-skip ID=...`
 */
import { timestampDate } from '@bufbuild/protobuf/wkt';
import { operatorSdk, run } from './lib/rpc';

function target() {
  const { ID, AGGREGATE } = process.env;
  if (ID && AGGREGATE) throw new Error('Pass ID or AGGREGATE, not both');
  if (ID) return { case: 'id' as const, value: ID };
  if (AGGREGATE) return { case: 'aggregateId' as const, value: AGGREGATE };
  throw new Error('Pass ID=<event id> or AGGREGATE=<aggregate id>');
}

run('outbox-dead', async () => {
  const command = process.argv[2] ?? 'list';
  if (command === 'list') {
    const { ops } = await operatorSdk();
    const { events, totalSize } = await ops.listDeadOutbox({});
    console.log(`${totalSize} dead event(s), ${events.length} shown.`);
    for (const e of events) {
      const at = e.createTime ? timestampDate(e.createTime).toISOString() : '-';
      console.log(
        `${e.id}  aggregate ${e.aggregateId}  tenant ${e.tenantId}  ${e.eventType}` +
          `  ${at}  attempts ${e.attempts}  ${e.lastError}`,
      );
    }
  } else if (command === 'redrive') {
    const request = { target: target() };
    const { ops } = await operatorSdk();
    const { count } = await ops.redriveOutbox(request);
    console.log(`Redrove ${count} dead event(s).`);
  } else if (command === 'skip') {
    const request = { target: target() };
    const { ops } = await operatorSdk();
    const { count } = await ops.skipOutbox(request);
    console.log(`Skipped ${count} dead event(s).`);
  } else {
    throw new Error(`Unknown command ${command}: use list, redrive or skip`);
  }
});
