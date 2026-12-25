/**
 * Dev data seeder — exercises the REAL running backend over RPC (Connect).
 *
 * Registers the tenant (TENANT_ID, default `dev`) with self sign-up on,
 * signs up an admin and an operator (UserService/SignUp) and grants them
 * their roles directly in the database, the one step the API cannot do; then
 * as that admin creates 20 demo users (UserAdminService/CreateUser) and ~50
 * analytics events of mixed types
 * (AnalyticsService/CreateEvent), a few points ledgers
 * (PointsAdminService), and seven days of visits (POST /api/v1/track).
 *
 * Requires the backend to be running (`make up && make dev`); it checks
 * http://localhost:3100/api/health first and exits with a friendly message
 * if the stack is down.
 *
 * Run: `make seed`
 *
 * Idempotent-ish: the calls that make users pass an idempotency_key, so re-running
 * the seeder does not duplicate users (duplicate-email errors are also
 * tolerated and reported as "skipped"), and the visits have the same ids and
 * times each time, so they count once, as do the 50 events. Run on another day
 * it adds that day's visits.
 */
import {
  RPC_URL,
  TENANT_ID,
  TRACK_URL,
  adminSdk,
  checkHealth,
  loginForToken,
  publicSdk,
  run,
} from './lib/rpc';
import { demoVisits, sendVisits } from './lib/demo-visits';
import { grantRole, registerTenant, withDb } from './lib/db';

const ADMIN = { name: 'Admin', email: 'admin@example.com', age: 35 };
const OPERATOR = { name: 'Operator', email: 'operator@example.com', age: 40 };

const PASSWORD = process.env.SEED_PASSWORD ?? 'Password123!';

const EVENT_TYPES = [
  'page_view',
  'button_click',
  'api_call',
  'error',
  'purchase',
] as const;

run('seed', async () => {
  await checkHealth();
  console.log(`✓ Backend healthy — seeding via RPC at ${RPC_URL}\n`);

  const { users } = publicSdk();

  // ── Tenant + admin ────────────────────────────────────────────────
  await withDb(() =>
    registerTenant({ id: TENANT_ID, name: TENANT_ID, selfSignup: true }),
  );
  console.log(`  + tenant ${TENANT_ID} (self sign-up on)`);

  let created = 0;
  let skipped = 0;
  // A repeated key answers with the user an earlier run made, not an error,
  // so only the time it was made tells the two apart.
  const startedAt = Math.floor(Date.now() / 1000);
  const count = (
    what: string,
    user: { email: string; id: string; createdAt?: { seconds: bigint } },
  ) => {
    if (Number(user.createdAt?.seconds ?? 0) < startedAt) {
      skipped++;
      console.log(`  ~ ${what} ${user.email} is already there (${user.id})`);
    } else {
      created++;
      console.log(`  + ${what} ${user.email} (${user.id})`);
    }
  };
  for (const [account, role] of [
    [ADMIN, 'admin'],
    [OPERATOR, 'operator'],
  ] as const) {
    try {
      const res = await users.signUp({
        ...account,
        password: PASSWORD,
        idempotencyKey: `seed-${account.email}`,
      });
      count(role, res);
    } catch (err) {
      skipped++;
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`  ~ skipped ${account.email}: ${msg.split('\n')[0]}`);
    }
    const token = await loginForToken(account.email, PASSWORD);
    const { id } = await publicSdk(() => token).users.getMe({});
    const granted = await withDb(() => grantRole(TENANT_ID, id, role));
    if (granted === 'missing') {
      throw new Error(`${account.email} could not be created in ${TENANT_ID}`);
    }
  }

  // Everything below runs as the admin: creating users for others and
  // writing analytics events both need roles a self-registered member lacks.
  const token = await loginForToken(ADMIN.email, PASSWORD);
  const { analytics } = publicSdk(() => token);
  const admin = await adminSdk(ADMIN.email, PASSWORD);

  // ── Users ─────────────────────────────────────────────────────────
  const toCreate = [
    ...Array.from({ length: 20 }, (_, i) => ({
      name: `Demo User ${String(i + 1).padStart(2, '0')}`,
      email: `demo${String(i + 1).padStart(2, '0')}@example.com`,
      age: 20 + ((i * 3) % 40),
    })),
  ];

  for (const u of toCreate) {
    try {
      const res = await admin.users.createUser({
        ...u,
        password: PASSWORD,
        idempotencyKey: `seed-${u.email}`,
      });
      count('user', res);
    } catch (err) {
      skipped++;
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`  ~ skipped ${u.email}: ${msg.split('\n')[0]}`);
    }
  }
  console.log(
    `\nUsers: ${created} created, ${skipped} skipped (already exist)\n`,
  );

  // ── Points ────────────────────────────────────────────────────────
  // Always the same five, with the same keys, so a second run adds no entry.
  const listed = await admin.users.listUsers({ pageSize: 100 });
  const idOf = new Map(listed.users.map((u) => [u.email, u.id]));
  const userIds = toCreate.flatMap((u) => idOf.get(u.email) ?? []);
  for (const userId of userIds.slice(0, 5)) {
    const entry = (n: number) => ({ userId, idempotencyKey: `seed-${n}` });
    await admin.points.grantPoints({
      ...entry(1),
      points: 500,
      reason: 'reward',
      note: 'Welcome gift',
    });
    await admin.points.spendPoints({
      ...entry(2),
      points: 120,
      reason: 'purchase',
      note: 'Coffee voucher',
    });
    console.log(`  + points for ${userId}`);
  }

  // ── Visits ────────────────────────────────────────────────────────
  const visits = demoVisits(userIds);
  try {
    await sendVisits(TRACK_URL, TENANT_ID, visits);
    console.log(`\nVisits: ${visits.length} events over the last seven days`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`\n  ~ visits failed: ${msg.split('\n')[0]}`);
  }

  // ── Analytics events ──────────────────────────────────────────────
  if (userIds.length === 0) userIds.push('seed-anonymous');

  let events = 0;
  for (let i = 0; i < 50; i++) {
    const eventType = EVENT_TYPES[i % EVENT_TYPES.length];
    const userId = userIds[i % userIds.length];
    try {
      await analytics.createEvent({
        eventType,
        userId,
        idempotencyKey: `seed-event-${i}`,
        metadata: JSON.stringify({
          source: 'seed-script',
          seq: i,
          page: `/demo/${i % 7}`,
        }),
      });
      events++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(
        `  ~ event ${i} (${eventType}) failed: ${msg.split('\n')[0]}`,
      );
    }
  }
  console.log(
    `Analytics: ${events}/50 events fired (types: ${EVENT_TYPES.join(', ')})\n`,
  );

  console.log(
    `Done. Log in to tenant ${TENANT_ID} with ${ADMIN.email} / ${PASSWORD} (admin), or ${OPERATOR.email} (operator, same password).`,
  );
});
