/**
 * Grants `admin` or `operator` to an existing user, by email or id.
 *
 * Deliberately a local script, not an API: the first admin cannot be granted
 * through the admin-only roles RPC (chicken-and-egg), and no role may grant
 * `operator` at all (policy/authz.rego), since it reaches every tenant. This
 * writes to the database directly, so it needs host/DB access.
 *
 * Usage: make promote-admin EMAIL=<email> [TENANT_ID=<tenant>]
 *        make promote-operator USER_ID=<id> [TENANT_ID=<tenant>]
 *
 * An email is looked up through the backend's internal tier (lib/db.ts), an id
 * needs the database only. The tenant defaults to 'dev', the tenant the seeder
 * and helm use: emails are unique per tenant, so one alone could name another
 * person.
 */
import { grantRole, userIdOf, withDb } from './lib/db';
import { run } from './lib/rpc';

run('promote', async () => {
  const [role, whoArg, tenantId = 'dev'] = process.argv.slice(2);
  const who = (whoArg ?? '').trim();
  if ((role !== 'admin' && role !== 'operator') || !who) {
    console.error('Usage: promote <admin|operator> <email|user id> [tenantId]');
    process.exit(1);
  }
  const userId = who.includes('@') ? await userIdOf(tenantId, who) : who;
  const outcome = userId
    ? await withDb(() => grantRole(tenantId, userId, role))
    : 'missing';
  if (outcome === 'missing') {
    console.error(
      `No user ${who} in tenant ${tenantId}. Register or seed first.`,
    );
    process.exit(1);
  }
  console.log(
    outcome === 'already'
      ? `${who} already has the ${role} role.`
      : `${who} now has the ${role} role. Roles are read from the member ` +
          `record, so it applies on the next request.`,
  );
});
