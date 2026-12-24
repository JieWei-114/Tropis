/**
 * Issues a partner API key over RPC (ApiKeyAdminService), as an admin of the
 * tenant, and prints its id and its secret: the only time the secret is
 * shown. The default admin is the one `make seed` creates.
 *
 * Usage: make api-key-create NAME=<partner> [SCOPES=tracking:write] [DAYS=<n>] [PER_MINUTE=<n>]
 *        ADMIN_EMAIL, ADMIN_PASSWORD, TENANT_ID and ADMIN_RPC_URL choose who and where.
 */
import { adminSdk, checkHealth, run } from './lib/rpc';

run('api-key-create', async () => {
  const [name, scopes = 'tracking:write', days = '0', perMinute = '0'] =
    process.argv.slice(2);
  if (!name) {
    console.error(
      'Usage: api-key-create <name> [scope,scope] [expiresInDays] [requestsPerMinute]',
    );
    process.exit(1);
  }
  await checkHealth();
  const { apiKeys } = await adminSdk(
    process.env.ADMIN_EMAIL ?? 'admin@example.com',
    process.env.ADMIN_PASSWORD ?? 'Password123!',
  );
  const { key, secret } = await apiKeys.createApiKey({
    name,
    scopes: scopes.split(','),
    expiresInDays: Number(days),
    requestsPerMinute: Number(perMinute), // 0: RATE_LIMIT_API_KEY
  });
  console.log(`key id: ${key?.id}\nsecret: ${secret}`);
});
