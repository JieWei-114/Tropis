/**
 * Grants `admin` or `operator` to an existing user, by email.
 *
 * Deliberately a local script, not an API: the first admin cannot be granted
 * through the admin-only roles RPC (chicken-and-egg), and no role may grant
 * `operator` at all (policy/authz.rego), since it reaches every tenant. This
 * writes to the database directly, so it needs host/DB access.
 *
 * Usage: make promote-admin EMAIL=<email> [TENANT_ID=<tenant>]
 *        make promote-operator EMAIL=<email> [TENANT_ID=<tenant>]
 *
 * The tenant defaults to 'dev', the tenant the seeder and helm use. Emails
 * are unique per tenant, not globally, so matching on email alone could
 * promote the wrong user.
 */
import { grantRole, withDb } from './lib/db';

async function main(): Promise<void> {
  const [role, emailArg, tenantId = 'dev'] = process.argv.slice(2);
  const email = (emailArg ?? '').trim().toLowerCase();
  if ((role !== 'admin' && role !== 'operator') || !email) {
    console.error('Usage: promote <admin|operator> <email> [tenantId]');
    process.exit(1);
  }
  const outcome = await withDb(() => grantRole(tenantId, email, role));
  if (outcome === 'missing') {
    console.error(
      `No user with email ${email} in tenant ${tenantId}. Register or seed first.`,
    );
    process.exit(1);
  }
  console.log(
    outcome === 'already'
      ? `${email} already has the ${role} role.`
      : `${email} now has the ${role} role. Roles are read from the member ` +
          `record, so it applies on the next request.`,
  );
}

main().catch((err: Error) => {
  console.error(`promote failed: ${err.message}`);
  process.exit(1);
});
