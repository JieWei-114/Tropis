/**
 * Issues a partner API key over RPC (ApiKeyAdminService), as an admin of the
 * tenant, and prints its id and its secret: the only time the secret is
 * shown. The default admin is the one `make seed` creates.
 *
 * Usage: make api-key-create NAME=<partner> [SCOPES=tracking:write] [DAYS=<n>] [PER_MINUTE=<n>]
 *        ADMIN_EMAIL, ADMIN_PASSWORD, TENANT_ID and ADMIN_RPC_URL choose who and where.
 */
import { ApiKeyAdminService } from '../src/gen/apikey/admin/v1/api_key_admin_pb';
import { adminRpcClient, bearer, checkHealth, loginForToken } from './lib/rpc';

async function main(): Promise<void> {
  const [name, scopes = 'tracking:write', days = '0', perMinute = '0'] =
    process.argv.slice(2);
  if (!name) {
    console.error(
      'Usage: api-key-create <name> [scope,scope] [expiresInDays] [requestsPerMinute]',
    );
    process.exit(1);
  }
  await checkHealth();
  const token = await loginForToken(
    process.env.ADMIN_EMAIL ?? 'admin@example.com',
    process.env.ADMIN_PASSWORD ?? 'Password123!',
  );
  const { key, secret } = await adminRpcClient(ApiKeyAdminService).createApiKey(
    {
      name,
      scopes: scopes.split(','),
      expiresInDays: Number(days),
      requestsPerMinute: Number(perMinute), // 0: RATE_LIMIT_API_KEY
    },
    bearer(token),
  );
  console.log(`key id: ${key?.id}\nsecret: ${secret}`);
}

main().catch((err: Error) => {
  console.error(`api-key-create failed: ${err.message}`);
  process.exit(1);
});
