/**
 * Writes a read model again from the users in the database, over
 * OpsAdminService. The worker does it in the background, a page at a time;
 * its log says when each tenant is done (event user.rebuild-done).
 *
 * Run: `make projection-rebuild PROJECTION=user-search [TENANT=<id>]`
 */
import { operatorSdk, run } from './lib/rpc';

run('projection-rebuild', async () => {
  const projection = process.env.PROJECTION;
  if (!projection) {
    throw new Error(
      'Pass PROJECTION=user-search, user-similarity or membership-graph',
    );
  }
  const { ops } = await operatorSdk();
  const { tenantCount } = await ops.rebuildProjection({
    projection,
    tenantId: process.env.TENANT ?? '',
  });
  console.log(
    `Queued the rebuild of ${projection} for ${tenantCount} tenant(s).`,
  );
});
