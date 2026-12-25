/**
 * Operator actions on jobs that spent their attempts, over OpsAdminService:
 *
 *   list              oldest first
 *   replay ID=<id>    run it again with a fresh attempt budget
 *
 * Run: `make jobs-dlq`, `make jobs-dlq-replay ID=...`
 */
import { timestampDate } from '@bufbuild/protobuf/wkt';
import { operatorSdk, run } from './lib/rpc';

run('jobs-dlq', async () => {
  const command = process.argv[2] ?? 'list';
  if (command === 'list') {
    const { ops } = await operatorSdk();
    const { jobs, more } = await ops.listDeadJobs({});
    if (jobs.length === 0) console.log('No dead-lettered jobs.');
    for (const j of jobs) {
      const at = j.failTime ? timestampDate(j.failTime).toISOString() : '-';
      console.log(
        `${j.id}  ${j.queue}/${j.name}  ${at}  tenant ${j.tenantId || '-'}` +
          `  reason: ${j.failReason}`,
      );
    }
    if (more) console.log('There are more.');
  } else if (command === 'replay') {
    const id = process.env.ID;
    if (!id) throw new Error('Pass ID=<dead-lettered job id>');
    const { ops } = await operatorSdk();
    const { queue, jobId } = await ops.redriveJob({ id });
    console.log(`Running again on ${queue} as job ${jobId}.`);
  } else {
    throw new Error(`Unknown command ${command}: use list or replay`);
  }
});
