/**
 * Registers a tenant, or updates one that exists. A tenant must be registered
 * before anyone can sign up or log in to it.
 *
 * Goes through TenantAdminService as an operator (OPERATOR_EMAIL,
 * OPERATOR_PASSWORD; the default is the one `make seed` creates). The first
 * tenant has no operator to sign in as yet: BOOTSTRAP=true writes it to the
 * database directly.
 *
 * Usage: make tenant-create ID=<tenantId> NAME=<name> [SELF_SIGNUP=true] [STATUS=active|suspended] [BOOTSTRAP=true]
 *
 * SELF_SIGNUP=true lets anyone create an account in the tenant (with the
 * least-privilege `member` role); otherwise only an admin of the tenant can
 * add users.
 */
import { Code, ConnectError } from '@connectrpc/connect';
import { TenantAdminService } from '../src/gen/tenant/admin/v1/tenant_admin_pb';
import { registerTenant, withDb, type TenantInput } from './lib/db';
import { adminRpcClient, bearer, checkHealth, loginForToken } from './lib/rpc';

async function overRpc(input: Required<TenantInput>): Promise<void> {
  await checkHealth();
  const auth = bearer(
    await loginForToken(
      process.env.OPERATOR_EMAIL ?? 'operator@example.com',
      process.env.OPERATOR_PASSWORD ?? 'Password123!',
    ),
  );
  const tenants = adminRpcClient(TenantAdminService);
  const { id, name, selfSignup, status } = input;
  try {
    await tenants.createTenant({ id, name, selfSignup }, auth);
    // A new tenant is active.
    if (status === 'active') return;
  } catch (err) {
    if (ConnectError.from(err).code !== Code.AlreadyExists) throw err;
  }
  await tenants.updateTenant(
    {
      ...input,
      updateMask: { paths: ['name', 'status', 'self_signup'] },
    },
    auth,
  );
}

async function main(): Promise<void> {
  const [id = '', name = id, selfSignup = 'false', status = 'active'] =
    process.argv.slice(2).map((arg) => arg.trim());
  if (!id || (status !== 'active' && status !== 'suspended')) {
    console.error(
      'Usage: tenant-create <tenantId> [name] [selfSignup=true|false] [status=active|suspended]',
    );
    process.exit(1);
  }
  const input = {
    id,
    name,
    selfSignup: selfSignup === 'true',
    status,
  } as const;

  if (process.env.BOOTSTRAP === 'true') {
    await withDb(() => registerTenant(input));
  } else {
    await overRpc(input);
  }
  console.log(
    `Tenant ${id} registered (name: ${name}, status: ${status}, self sign-up: ${selfSignup}).`,
  );
}

main().catch((err: Error) => {
  console.error(`tenant-create failed: ${err.message}`);
  process.exit(1);
});
