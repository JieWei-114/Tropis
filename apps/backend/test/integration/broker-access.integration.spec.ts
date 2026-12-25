import { createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Pulsar from 'pulsar-client';
import { CapabilityUnavailableError } from '../../src/infrastructure/capability';
import { PulsarMessagingAdapter } from '../../src/infrastructure/messaging/adapters/pulsar/pulsar-messaging.adapter';
import { toTenantId } from '../../src/kernel/keyspace';
import { describeWithDocker } from '../support/docker';
import {
  readyOrStop,
  startContainer,
  waitUntil,
  type StartedContainer,
} from '../support/containers';

jest.setTimeout(400_000);

const INFRA = join(__dirname, '../../../../infra/pulsar');
const NAMESPACE = 'tropis/test';
const tenant = toTenantId('acme');

const key = randomBytes(32);
const base64url = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');
function tokenFor(sub: string): string {
  const body = `${base64url({ alg: 'HS256' })}.${base64url({ sub })}`;
  return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
}

// The broker as docs/deployment.md#pulsar-access sets it up: broker-auth.env,
// then setup.sh with access.txt.
describeWithDocker('Pulsar access')('Pulsar access', () => {
  let broker: StartedContainer;
  const open: { close(): Promise<unknown> }[] = [];

  function as(token?: string): PulsarMessagingAdapter {
    const client = new Pulsar.Client({
      serviceUrl: `pulsar://${broker.host}:${broker.port(6650)}`,
      operationTimeoutSeconds: 10,
      ...(token
        ? { authentication: new Pulsar.AuthenticationToken({ token }) }
        : {}),
      log: () => undefined,
    });
    const adapter = new PulsarMessagingAdapter(client, {
      namespace: NAMESPACE,
    });
    open.unshift(adapter, client);
    return adapter;
  }
  const role = (name: string) => as(tokenFor(`tropis-test-${name}`));

  beforeAll(async () => {
    const superuser = tokenFor('tropis-superuser');
    const settings = Object.fromEntries(
      readFileSync(join(INFRA, 'broker-auth.env'), 'utf8')
        .split('\n')
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => line.split(/=(.*)/).slice(0, 2)),
    ) as Record<string, string>;
    broker = startContainer({
      image: 'apachepulsar/pulsar:3.3.0',
      label: 'pulsar-access',
      ports: [6650, 8080],
      env: {
        ...settings,
        PULSAR_PREFIX_tokenSecretKey: `data:;base64,${key.toString('base64')}`,
        brokerClientAuthenticationParameters: `token:${superuser}`,
      },
      volumes: { [INFRA]: '/access' },
      command: [
        'sh',
        '-c',
        'bin/apply-config-from-env.py conf/standalone.conf && exec bin/pulsar standalone -nss -nfw',
      ],
    });
    await readyOrStop(broker, () =>
      waitUntil(
        'pulsar',
        async () => {
          const res = await fetch(
            `http://${broker.host}:${broker.port(8080)}/admin/v2/brokers/health`,
            { headers: { authorization: `Bearer ${superuser}` } },
          );
          return res.ok;
        },
        180_000,
        broker,
      ),
    );
    execFileSync('docker', [
      'exec',
      '-e',
      `PULSAR_ADMIN=bin/pulsar-admin --auth-plugin org.apache.pulsar.client.impl.auth.AuthenticationToken --auth-params token:${superuser}`,
      broker.name,
      'sh',
      '/access/setup.sh',
      NAMESPACE,
    ]);
  });

  afterAll(async () => {
    for (const it of open) await it.close().catch(() => undefined);
    await broker?.stop();
  });

  it('carries an event from the public role to the worker', async () => {
    const received: unknown[] = [];
    const subscription = await role('worker').subscribe(
      'tracking-events',
      'sub',
      (message) => {
        received.push(message);
        return Promise.resolve();
      },
    );
    await role('public').publish(tenant, 'tracking-events', { events: [] });
    await waitUntil(
      'the event',
      () => Promise.resolve(received.length === 1),
      20_000,
    );
    await subscription.close();
  });

  it('refuses an event the public role makes up, or wants to read', async () => {
    const publicApi = role('public');
    // Not a poison message: the outbox keeps it until somebody grants the right.
    await expect(
      publicApi.publish(tenant, 'user-events', { userId: 'u1' }),
    ).rejects.toBeInstanceOf(CapabilityUnavailableError);
    await expect(
      publicApi.subscribe('user-events', 'spy', () => Promise.resolve()),
    ).rejects.toThrow(/Authorization/);
  });

  it('reads dead letters as the admin role', async () => {
    await expect(
      role('admin').deadMessages('user-events', 'user-processor-sub', 1),
    ).resolves.toEqual({ messages: [], more: false });
  });

  it('is ready with a token and lets nobody in without one', async () => {
    await expect(role('public').health()).resolves.toMatchObject({
      status: 'up',
    });
    await expect(as().health()).resolves.toMatchObject({ status: 'down' });
    // The same role of another environment on the same cluster.
    await expect(
      as(tokenFor('tropis-staging-worker')).health(),
    ).resolves.toMatchObject({ status: 'down' });
  });
});
