/**
 * Prints the hash an email address has in the logs, so its records can be
 * found: `hmac:<16 hex>` under LOG_HASH_KEY (redaction.ts hashEmail). Use the
 * key of the environment whose logs you search; it is never printed.
 *
 *   LOG_HASH_KEY="$(vault kv get -field=LOG_HASH_KEY secret/tropis)" \
 *     pnpm --filter @tropis/backend log:hash-email alice@example.com
 */
import { hashEmail } from '../src/common/observability/redaction';

const emails = process.argv.slice(2);
if (emails.length === 0 || !process.env.LOG_HASH_KEY) {
  console.error(
    'usage: LOG_HASH_KEY=<the environment key> log:hash-email <email> [...]',
  );
  process.exit(2);
}
for (const email of emails) console.log(`${email}\t${hashEmail(email)}`);
