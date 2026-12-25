import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as http2 from 'node:http2';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createGrpcTransport } from '@connectrpc/connect-node';
import { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { mutualTls } from '../../src/infrastructure/connections/tls';
import { CONFORMANCE_KEYS } from '../../src/infrastructure/crypto/__tests__/keys.conformance';
import { NativeKeysAdapter } from '../../src/infrastructure/crypto/adapters/native/native-keys.adapter';
import { toTenantId } from '../../src/kernel/keyspace';
import { postgresPoolConfig } from '../../src/infrastructure/relational/adapters/postgres/postgres-relational.module';
import { RpcListener } from '../../src/transport/rpc/rpc-listener';
import { describeWithDocker } from '../support/docker';
import {
  freePort,
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../support/containers';

jest.setTimeout(120_000);

const openssl = (...args: string[]) =>
  execFileSync('openssl', args, { stdio: 'pipe' });

/** A CA, and a directory per name as cert-manager's Secret would mount it. */
function authority(root: string, ca: string) {
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    `/CN=${ca}`,
    '-keyout',
    join(root, `${ca}.key`),
    '-out',
    join(root, `${ca}.crt`),
  );
  return (name: string): string => {
    const dir = mkdtempSync(join(root, `${name}-`));
    const file = (f: string) => join(dir, f);
    openssl(
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      `/CN=${name}`,
      '-keyout',
      file('tls.key'),
      '-out',
      file('csr'),
    );
    writeFileSync(file('ext'), 'subjectAltName=DNS:localhost,IP:127.0.0.1');
    openssl(
      'x509',
      '-req',
      '-days',
      '1',
      '-in',
      file('csr'),
      '-extfile',
      file('ext'),
      '-CA',
      join(root, `${ca}.crt`),
      '-CAkey',
      join(root, `${ca}.key`),
      '-CAcreateserial',
      '-out',
      file('tls.crt'),
    );
    execFileSync('cp', [join(root, `${ca}.crt`), file('ca.crt')]);
    return dir;
  };
}

/** MTLS_DIR against a real server and on the internal RPC listener. */
describe('mutual TLS', () => {
  const root = mkdtempSync(join(tmpdir(), 'mtls-'));
  const issue = authority(root, 'internal');
  const backend = issue('tropis_app');
  const stranger = authority(root, 'somebody-else')('tropis_app');
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  describe('the internal RPC listener', () => {
    let listener: RpcListener;
    let port: number;
    beforeAll(async () => {
      listener = new RpcListener(
        (_req, res) => res.end('served'),
        mutualTls(issue('backend-internal')),
      );
      port = await listener.listen(0, '127.0.0.1');
    });
    afterAll(() => listener.close());

    /** The body of one HTTP/2 call. */
    const call = (options: tls.ConnectionOptions) =>
      new Promise<string>((resolve, reject) => {
        const session = http2.connect(`https://localhost:${port}`, options);
        session.once('error', reject);
        const stream = session.request({ ':path': '/' });
        let body = '';
        stream.on('data', (chunk: Buffer) => (body += chunk.toString()));
        stream.once('error', reject);
        stream.once('end', () => {
          session.close();
          resolve(body);
        });
      });

    it('serves a caller with a certificate of the same CA', async () => {
      await expect(call(mutualTls(backend))).resolves.toBe('served');
    });

    it.each([
      ['no certificate', () => ({ ca: mutualTls(backend).ca })],
      [
        "another CA's",
        () => ({ ...mutualTls(stranger), ca: mutualTls(backend).ca }),
      ],
    ])('refuses a caller with %s', async (_name, options) => {
      // The caller may learn of it by an error or by a connection that ends.
      const answer = await call(options()).catch(() => 'refused');
      expect(answer).not.toBe('served');
    });

    it('does not speak cleartext', async () => {
      const socket = net.connect(port, '127.0.0.1');
      let answer = '';
      socket.on('data', (d: Buffer) => (answer += d.toString('latin1')));
      socket.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
      await new Promise((r) => socket.once('close', r));
      expect(answer).not.toContain('served');
    });
  });

  // Needs a built binary: `cargo build -p keys`.
  const KEYS = resolve(__dirname, '../../../../target/debug/keys');
  (existsSync(KEYS) ? describe : describe.skip)('the keys service', () => {
    const data = 'keys-data-token-for-tls-tests-32-chars';
    let service: ChildProcess;
    let port: number;
    /** The backend's client, or one with TLS files it would not have. */
    const keysAt = (scheme: string, tls: string | object = {}) => {
      const baseUrl = `${scheme}://localhost:${port}`;
      return typeof tls === 'string'
        ? new NativeKeysAdapter(baseUrl, { data }, tls)
        : new NativeKeysAdapter(
            baseUrl,
            { data },
            undefined,
            createGrpcTransport({ baseUrl, nodeOptions: tls }),
          );
    };
    const makesAKey = (keys: NativeKeysAdapter) =>
      keys.userDataKeys
        .create({ tenantId: toTenantId('acme'), subject: 'user/u1' })
        .then(
          () => 'made',
          () => 'refused',
        );

    beforeAll(async () => {
      port = await freePort();
      service = spawn(KEYS, [], {
        env: {
          ...CONFORMANCE_KEYS,
          GRPC_PORT: String(port),
          OPS_PORT: String(await freePort()),
          KEYS_SERVICE_TOKEN: 'keys-service-token-for-tls-tests-32-ch',
          KEYS_ADMIN_TOKEN: 'keys-admin-token-for-tls-tests-32-chars',
          KEYS_DATA_TOKEN: data,
          MTLS_DIR: issue('keys-svc'),
          SHUTDOWN_DELAY_MS: '0',
          RUST_LOG: 'warn',
        },
        stdio: 'ignore',
      });
      await waitUntil(
        'keys service',
        async () => (await makesAKey(keysAt('https', backend))) === 'made',
        30_000,
      );
    });
    afterAll(() => {
      service?.kill('SIGTERM');
    });

    it.each([
      ['no certificate', 'https', () => ({ ca: mutualTls(backend).ca })],
      [
        "another CA's",
        'https',
        () => ({ ...mutualTls(stranger), ca: mutualTls(backend).ca }),
      ],
      ['cleartext', 'http', () => ({})],
    ])('refuses a caller with %s', async (_name, scheme, tls) => {
      expect(await makesAKey(keysAt(scheme, tls()))).toBe('refused');
    });

    it('is not believed with a certificate of another CA', async () => {
      const tls = { ...mutualTls(backend), ca: mutualTls(stranger).ca };
      expect(await makesAKey(keysAt('https', tls))).toBe('refused');
    });
  });

  describeWithDocker('mutual TLS to PostgreSQL')('PostgreSQL', () => {
    let container: StartedContainer;

    beforeAll(async () => {
      const server = issue('postgres');
      // The key must be the server's own; the rule asks for a certificate that
      // names the user, and for no password.
      writeFileSync(
        join(root, 'start.sh'),
        `set -e
cp /tls/* /tmp/ && chown postgres /tmp/tls.key && chmod 600 /tmp/tls.key
printf 'local all all trust\\nhostssl all all all cert\\n' > /tmp/hba && chown postgres /tmp/hba
exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/tls.crt -c ssl_key_file=/tmp/tls.key \\
  -c ssl_ca_file=/tmp/ca.crt -c hba_file=/tmp/hba
`,
      );
      container = startContainer({
        image: 'postgres:16-alpine',
        label: 'mtls-postgres',
        ports: [5432],
        env: { POSTGRES_USER: 'tropis_app', POSTGRES_PASSWORD: 'unused' },
        volumes: { [server]: '/tls', [join(root, 'start.sh')]: '/start.sh' },
        command: ['sh', '/start.sh'],
      });
      await readyOrStop(container, () =>
        waitUntil(
          'postgres',
          () => connect(backend).then(() => true),
          60_000,
          container,
        ),
      );
    });
    afterAll(() => container?.stop());

    /** Signs in with the backend's own pool settings. */
    async function connect(mtlsDir?: string): Promise<string> {
      const client = new Client(
        postgresPoolConfig(
          new ConfigService({
            POSTGRES_HOST: 'localhost',
            POSTGRES_PORT: container.port(5432),
            POSTGRES_DB: 'tropis_app',
            POSTGRES_SSL: 'true',
            POSTGRES_SSL_CA: mutualTls(backend).ca,
            MTLS_DIR: mtlsDir,
            POSTGRES_POOL_MAX: 1,
            POSTGRES_CONNECTION_TIMEOUT_MS: 5_000,
            POSTGRES_STATEMENT_TIMEOUT_MS: 5_000,
            POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS: 5_000,
          }),
          { username: 'tropis_app', password: '' },
          null,
        ),
      );
      client.on('error', () => undefined);
      await client.connect();
      try {
        const { rows } = await client.query<{ dn: string }>(
          'SELECT client_dn AS dn FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
        );
        return rows[0].dn;
      } finally {
        await client.end();
      }
    }

    it('signs in with the certificate, and not without it', async () => {
      await expect(connect(backend)).resolves.toBe('/CN=tropis_app');
      await expect(connect()).rejects.toThrow(/certificate/);
      await expect(connect(stranger)).rejects.toThrow();
    });
  });
});
