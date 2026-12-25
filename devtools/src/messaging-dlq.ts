/**
 * Operator actions on messages a subscription could not handle, over
 * OpsAdminService:
 *
 *   list     [TOPIC=<topic>] [SUB=<subscription>]        oldest first; every
 *                                                        topic without one
 *   redrive  TOPIC=<topic> SUB=<subscription> [COUNT=n]  publish the oldest
 *                                                        again (default 1)
 *
 * Only the subscription that gave a message up handles it again, and it dedups
 * on the event id, so redriving an event that was handled after all changes
 * nothing. The console's Operations page does the same.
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
  if (command === 'list') {
    const { ops } = await operatorSdk();
    const { messages, more } = await ops.listDeadMessages({
      topic: process.env.TOPIC,
      subscription: process.env.SUB,
    });
    if (messages.length === 0) console.log('No dead-lettered messages.');
    messages.forEach((m, i) =>
      console.log(
        `#${i + 1}  ${m.topic}/${m.subscription || '-'}` +
          `  id ${m.eventId || '-'}  type ${m.eventType || '-'}` +
          `  tenant ${m.tenantId || '-'}  tried ${m.attempts || '?'} times` +
          `  ${m.reason}: ${m.error}`,
      ),
    );
    if (more) console.log('There are more.');
  } else if (command === 'redrive') {
    const from = { topic: required('TOPIC'), subscription: required('SUB') };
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
