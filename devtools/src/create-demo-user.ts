/**
 * Creates one fresh user over RPC and prints `<workflowId> <email>`.
 *
 * Used by apps/backend/scripts/temporal-demo.sh, which needs the workflow id to poll
 * Temporal and the email to count follow-up mails in Mailpit. It goes through
 * the real UserService/SignUp so the whole pipeline runs — outbox -> Pulsar ->
 * UserProcessor -> userOnboardingWorkflow — which is the point of the demo.
 *
 * The workflow id is the engine-side id: the processor's `onboarding-<userId>`
 * behind the workflow port's tenant prefix `t.<tenantId>:`; keep them in step.
 *
 * Run: `make wf-demo`.
 */
import { TENANT_ID, checkHealth, publicSdk, run } from './lib/rpc';

const PASSWORD = process.env.DEMO_PASSWORD ?? 'Password123!';

run('create-demo-user', async () => {
  await checkHealth();

  const { users } = publicSdk();

  // Unique per run so each demo gets its own workflow and its own mailbox.
  const stamp = Date.now();
  const email = `wfdemo-${stamp}@example.com`;

  const user = await users.signUp({
    name: `Workflow Demo ${stamp}`,
    email,
    password: PASSWORD,
    age: 30,
    idempotencyKey: `wf-demo-${stamp}`,
  });

  // stdout is parsed by the demo script — one line, two fields, nothing else.
  console.log(`t.${TENANT_ID}:onboarding-${user.id} ${user.email}`);
});
