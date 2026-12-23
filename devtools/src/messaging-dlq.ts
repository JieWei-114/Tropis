/**
 * Operator actions on messages a subscription could not handle, over
 * OpsAdminService:
 *
 *   list     TOPIC=<topic> SUB=<subscription>            oldest first
 *   redrive  TOPIC=<topic> SUB=<subscription> [COUNT=n]  publish the oldest
 *                                                        again (default 1)
 *
 * Every consumer dedups on the event id a message carries, so redriving an
 * event that was handled after all changes nothing.
 *
 * Run: `make messaging-dlq TOPIC=... SUB=...`, `make messaging-dlq-redrive ...`
 */
import { operatorSdk, run } from './lib/rpc';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Pass ${name}=<value>`);
  return value;
}

run('messaging-dlq', async () => {
  const command = process.argv[2] ?? 'list';
  const from = { topic: required('TOPIC'), subscription: required('SUB') };
  if (command === 'list') {
    const { ops } = await operatorSdk();
    const { messages } = await ops.listDeadMessages(from);
    if (messages.length === 0) console.log('No dead-lettered messages.');
    messages.forEach((m, i) =>
      console.log(
        `#${i + 1}  id ${m.eventId || '-'}  type ${m.eventType || '-'}` +
          `  tenant ${m.tenantId || '-'}  ${m.reason}: ${m.error}`,
      ),
    );
  } else if (command === 'redrive') {
    const count = Number(process.env.COUNT ?? 1);
    if (!Number.isInteger(count) || count < 1) {
      throw new Error('COUNT must be a positive integer');
    }
    const { ops } = await operatorSdk();
    const res = await ops.redriveMessages({ ...from, count });
    console.log(`Redrove ${res.count} message(s) to ${from.topic}.`);
  } else {
    throw new Error(`Unknown command ${command}: use list or redrive`);
  }
});
