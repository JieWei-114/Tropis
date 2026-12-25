/**
 * Registers a tenant, or updates one that exists. A tenant must be registered
 * before anyone can sign up or log in to it.
 *
 * Goes through TenantAdminService as an operator (OPERATOR_EMAIL,
 * OPERATOR_PASSWORD; the default is the one `make seed` creates). The first
 * tenant has no operator to sign in as yet: BOOTSTRAP=true writes it to the
 * database directly.
 *
 * Usage: make tenant-create ID=<tenantId> NAME=<name> [SELF_SIGNUP=true] [STATUS=active|suspended] [REGION=<region>] [BOOTSTRAP=true]
 *
 * SELF_SIGNUP=true lets anyone create an account in the tenant (with the
 * least-privilege `member` role); otherwise only an admin of the tenant can
 * add users. REGION (e.g. eu-west-1) records where the tenant's data belongs;
 * nothing is stored or routed by it. Left out, an existing tenant keeps its own.
 */
import { Code, ConnectError } from '@tropis/sdk';
import { registerTenant, withDb, type TenantInput } from './lib/db';
import { operatorSdk, run } from './lib/rpc';

async function overRpc(input: Required<TenantInput>): Promise<void> {
  const { tenants } = await operatorSdk();
  const { id, name, selfSignup, status, region } = input;
  try {
    await tenants.createTenant({ id, name, selfSignup, region });
    // A new tenant is active.
    if (status === 'active') return;
  } catch (err) {
    if (ConnectError.from(err).code !== Code.AlreadyExists) throw err;
  }
  await tenants.updateTenant({
    ...input,
    updateMask: {
      paths: ['name', 'status', 'self_signup', ...(region ? ['region'] : [])],
    },
  });
}

run('tenant-create', async () => {
  const [
    id = '',
    name = id,
    selfSignup = 'false',
    status = 'active',
    region = '',
  ] = process.argv.slice(2).map((arg) => arg.trim());
  if (!id || (status !== 'active' && status !== 'suspended')) {
    console.error(
      'Usage: tenant-create <tenantId> [name] [selfSignup=true|false] [status=active|suspended] [region]',
    );
    process.exit(1);
  }
  const input = {
    id,
    name,
    selfSignup: selfSignup === 'true',
    status,
    region,
  } as const;

  if (process.env.BOOTSTRAP === 'true') {
    await withDb(() => registerTenant(input));
  } else {
    await overRpc(input);
  }
  console.log(
    `Tenant ${id} registered (name: ${name}, status: ${status}, self sign-up: ${selfSignup}${region && `, region: ${region}`}).`,
  );
});
