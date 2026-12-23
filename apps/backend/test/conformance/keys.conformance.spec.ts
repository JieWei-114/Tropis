import { spawn, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { resolve } from 'path';
import { NativeKeysAdapter } from '../../src/infrastructure/crypto/adapters/native/native-keys.adapter';
import {
  CONFORMANCE_KEYS,
  describeKeyHolder,
} from '../../src/infrastructure/crypto/__tests__/keys.conformance';
import { freePort, waitUntil } from '../support/containers';

jest.setTimeout(120_000);

/**
 * Runs the conformance suite against the real keys service
 * (services/rust/keys). Needs a built binary: `cargo build -p keys`.
 */
const SERVICE_TOKEN = 'conformance-service-token-32-chars!!';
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

  beforeAll(async () => {
    const port = await freePort();
    child = spawn(BINARY, [], {
      env: {
        ...process.env,
        ...CONFORMANCE_KEYS,
        GRPC_PORT: String(port),
        OPS_PORT: String(await freePort()),
        KEYS_SERVICE_TOKEN: SERVICE_TOKEN,
        SHUTDOWN_DELAY_MS: '0',
        RUST_LOG: 'warn',
      },
      stdio: 'ignore',
    });
    adapter = new NativeKeysAdapter(`http://127.0.0.1:${port}`, SERVICE_TOKEN);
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
});
