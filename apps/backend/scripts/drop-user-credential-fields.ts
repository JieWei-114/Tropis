/**
 * Removes the password hashes and provider identities `users` still holds
 * from before they moved to `credentials` (migration 0006). Run it once the
 * release that reads `credentials` is the only one running
 * (docs/deployment.md#dropping-the-old-credential-fields).
 *
 *   MONGODB_URI='<uri>' pnpm --filter @tropis/backend contract:drop-user-credential-fields            # report only
 *   MONGODB_URI='<uri>' pnpm --filter @tropis/backend contract:drop-user-credential-fields --confirm  # remove
 */
import mongoose from 'mongoose';
import { withDb } from './lib/db';
import { dropUserCredentialFields } from '../src/foundation/identity/migrations/user-credentials';

async function main(): Promise<void> {
  const confirm = process.argv.includes('--confirm');
  const { kind, users, uncopied } = await withDb(() =>
    dropUserCredentialFields(mongoose.connection.db!, { confirm }),
  );
  console.log(
    kind === 'dry-run'
      ? `${users} users hold the old fields, ${uncopied} of them not copied yet. Run again with --confirm to copy those and remove the fields.`
      : `Old credential fields removed from ${users} users (${uncopied} copied first).`,
  );
}

main().catch((err: Error) => {
  console.error(`drop-user-credential-fields failed: ${err.message}`);
  process.exit(1);
});
