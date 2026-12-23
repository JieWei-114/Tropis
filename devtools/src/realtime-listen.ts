/**
 * Prints everything the server pushes to one user, with a timestamp: the
 * event stream (GET /api/realtime/events) and, for a user who may see it, who
 * is online (Socket.IO, /ws). Uses the SDK, so it reconnects and resumes as
 * the console does: restart the backend while it runs and see. Ctrl-C exits.
 * Node keeps no cookies, so the session cannot be refreshed: it ends with the
 * access token, after 15 minutes.
 *
 * Signs in as admin@example.com / Password123! (the `make seed` admin);
 * override with SDK_EMAIL / SDK_PASSWORD, the server with REST_URL.
 *
 * Run: `make realtime-listen`  (→ pnpm --filter @tropis/devtools realtime-listen)
 */
import { createApi } from '@tropis/sdk';
import {
  createEventStream,
  createPresence,
  RealtimeEventSchema,
} from '@tropis/sdk/realtime';
import { toJson } from '@bufbuild/protobuf';

const REST_URL = process.env.REST_URL ?? 'http://localhost:3100';
const EMAIL = process.env.SDK_EMAIL ?? 'admin@example.com';
const PASSWORD = process.env.SDK_PASSWORD ?? 'Password123!';

const print = (what: string, value?: unknown) =>
  console.log(
    `[${new Date().toISOString()}] ${what}`,
    ...(value === undefined ? [] : [JSON.stringify(value)]),
  );

async function main(): Promise<void> {
  const api = createApi({
    rpcBaseUrl: process.env.RPC_URL ?? 'http://localhost:50051',
    restBaseUrl: REST_URL,
    tenantId: process.env.TENANT_ID ?? 'dev',
  });
  try {
    await api.login(EMAIL, PASSWORD);
  } catch (err) {
    console.error(
      `✗ Login as ${EMAIL} at ${REST_URL} failed: ${err instanceof Error ? err.message : String(err)}` +
        `\n  Checklist: backend up? (make dev) · user seeded? (make seed)`,
    );
    process.exit(1);
  }
  const { session } = api;
  createEventStream({ baseUrl: REST_URL, session }).subscribe(
    (event) => print('event', toJson(RealtimeEventSchema, event)),
    (open) => print(open ? 'stream open' : 'stream closed'),
  );
  createPresence({ url: REST_URL, session }).subscribe((online) =>
    print('online', online && Object.fromEntries(online)),
  );
  process.on('SIGINT', () => process.exit(0));
}

void main();
