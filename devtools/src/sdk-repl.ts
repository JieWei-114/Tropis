/**
 * SDK REPL — a Node REPL with the @tropis/sdk `createApi` facade preloaded and
 * already logged in, so you can poke the real backend interactively:
 *
 *   > await api.admin.listUsers()
 *   > await api.fireEvent('button_click', 'me', { from: 'repl' })
 *
 * Transport note: the SDK's connect-web Connect transport needs a WHATWG
 * fetch — Node 22 ships one, so the REPL takes the exact browser path:
 * SDK → backend public RPC listener :50051 (Connect protocol), no proxy in
 * between. Only the backend has to be up (`make dev`). What the server pushes
 * is printed by `make realtime-listen`.
 *
 * Login: admin@example.com / Password123! (the `make seed` admin) — override
 * with SDK_EMAIL / SDK_PASSWORD, or endpoints with RPC_URL /
 * ADMIN_RPC_URL / REST_URL.
 *
 * Run: `make sdk-repl`  (→ pnpm --filter @tropis/devtools sdk-repl — uses tsx,
 * not ts-node, because the SDK is an ESM TypeScript workspace package).
 */

import * as repl from 'node:repl';
import { createApi } from '@tropis/sdk';

const RPC_URL = process.env.RPC_URL ?? 'http://localhost:50051';
const ADMIN_RPC_URL = process.env.ADMIN_RPC_URL ?? 'http://localhost:50071';
const REST_URL = process.env.REST_URL ?? 'http://localhost:3100';
const EMAIL = process.env.SDK_EMAIL ?? 'admin@example.com';
const PASSWORD = process.env.SDK_PASSWORD ?? 'Password123!';

async function main(): Promise<void> {
  const api = createApi({
    rpcBaseUrl: RPC_URL,
    adminRpcBaseUrl: ADMIN_RPC_URL,
    restBaseUrl: REST_URL,
    tenantId: process.env.TENANT_ID ?? 'dev',
  });

  console.log(`Logging in as ${EMAIL} (RPC ${RPC_URL}, REST ${REST_URL})…`);
  try {
    await api.login(EMAIL, PASSWORD);
  } catch (err) {
    console.error(
      `✗ Login failed: ${err instanceof Error ? err.message : String(err)}` +
        `\n  Checklist: backend up? (make dev) · user seeded? (make seed)`,
    );
    process.exit(1);
  }

  const functionsOf = (o: object) =>
    Object.entries(o)
      .filter(([, v]) => typeof v === 'function')
      .map(([k]) => k);
  console.log(
    `\n✓ Logged in. In scope: \`api\` (the SDK facade) and \`token\` (the JWT).` +
      `\n  Methods: ${functionsOf(api).join(', ')}` +
      `\n  Admin:   ${functionsOf(api.admin).join(', ')}` +
      `\n  Example: await api.admin.listUsers()\n`,
  );

  const r = repl.start({ prompt: 'sdk> ' });
  r.context.api = api;
  r.context.token = api.session.getToken();
  r.on('exit', () => process.exit(0));
}

void main();
