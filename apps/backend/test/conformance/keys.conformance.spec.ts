import { spawn, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { resolve } from 'path';
import { NativeKeysAdapter } from '../../src/infrastructure/crypto/adapters/native/native-keys.adapter';
import {
  CONFORMANCE_KEYS,
  describeKeyHolder,
} from '../../src/infrastructure/crypto/__tests__/keys.conformance';
import { toTenantId } from '../../src/kernel/keyspace';
import { freePort, waitUntil } from '../support/containers';

jest.setTimeout(120_000);

/**
 * Runs the conformance suite against the real keys service
 * (services/rust/keys). Needs a built binary: `cargo build -p keys`.
 */
const SERVICE_TOKEN = 'conformance-service-token-32-chars!!';
const ADMIN_TOKEN = 'conformance-admin-token-of-32-chars!!';
const DATA_TOKEN = 'conformance-data-token-of-32-chars!!!';
const BINARY = resolve(__dirname, '../../../../target/debug/keys');
const describeWithBinary = existsSync(BINARY) ? describe : describe.skip;
if (!existsSync(BINARY)) {
  process.emitWarning(
    `[integration] ${BINARY} not built — skipping keys service conformance. Run \`cargo build -p keys\`.`,
  );
}

describeWithBinary('Keys service', () => {
  let child: ChildProcess;
  let adapter: NativeKeysAdapter;
  let url: string;

  beforeAll(async () => {
    const port = await freePort();
    child = spawn(BINARY, [], {
      env: {
        ...process.env,
        ...CONFORMANCE_KEYS,
        GRPC_PORT: String(port),
        OPS_PORT: String(await freePort()),
        KEYS_SERVICE_TOKEN: SERVICE_TOKEN,
        KEYS_ADMIN_TOKEN: ADMIN_TOKEN,
        KEYS_DATA_TOKEN: DATA_TOKEN,
        SHUTDOWN_DELAY_MS: '0',
        RUST_LOG: 'warn',
      },
      stdio: 'ignore',
    });
    url = `http://127.0.0.1:${port}`;
    adapter = new NativeKeysAdapter(url, {
      signIn: SERVICE_TOKEN,
      admin: ADMIN_TOKEN,
      data: DATA_TOKEN,
    });
    await waitUntil(
      'keys service',
      async () => (await adapter.signatures.health()).status === 'up',
      30_000,
    );
  });

  afterAll(() => {
    child?.kill('SIGTERM');
  });

  describeKeyHolder('native', () => adapter);

  // BAD_GATEWAY: refused as FORBIDDEN, which is our fault and not the person's.
  it('gives each role its own operations and no other', async () => {
    const claims = {
      sub: 'u1',
      email: 'a@example.com',
      tenantId: 'acme',
      jti: 't1',
      tv: 0,
    };
    const tenant = toTenantId('acme');
    const admin = new NativeKeysAdapter(url, { admin: ADMIN_TOKEN });
    const signIn = new NativeKeysAdapter(url, { signIn: SERVICE_TOKEN });

    await expect(admin.tokens.sign(claims, 900)).rejects.toMatchObject({
      code: 'BAD_GATEWAY',
    });
    await expect(
      signIn.signatures.issueSecret(tenant, 'ak'),
    ).rejects.toMatchObject({ code: 'BAD_GATEWAY' });

    const data = new NativeKeysAdapter(url, { data: DATA_TOKEN });
    await expect(data.tokens.sign(claims, 900)).rejects.toMatchObject({
      code: 'BAD_GATEWAY',
    });
    await expect(
      data.signatures.issueSecret(tenant, 'ak'),
    ).rejects.toMatchObject({ code: 'BAD_GATEWAY' });

    const owner = { tenantId: tenant, subject: 'points/u1' };
    await expect(signIn.dataKeys.create(owner)).rejects.toMatchObject({
      code: 'BAD_GATEWAY',
    });
    const { wrapped } = await admin.dataKeys.create(owner);
    await expect(signIn.dataKeys.open(owner, wrapped)).rejects.toMatchObject({
      code: 'BAD_GATEWAY',
    });

    await expect(signIn.tokens.sign(claims, 900)).resolves.toBeTruthy();
    await expect(
      admin.signatures.issueSecret(tenant, 'ak'),
    ).resolves.toBeTruthy();
    for (const role of [admin, signIn]) {
      expect((await role.signatures.health()).status).toBe('up');
    }
  });
});
