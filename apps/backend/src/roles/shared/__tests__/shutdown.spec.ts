import {
  Injectable,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createClient, type ConnectRouter } from '@connectrpc/connect';
import {
  connectNodeAdapter,
  createGrpcTransport,
} from '@connectrpc/connect-node';
import { HealthService } from '../../../gen/health/v1/health_pb';
import { RpcListener } from '../../../infrastructure/rpc/rpc-listener';
import type { RpcRequestHandler } from '../../../infrastructure/rpc/rpc-cors';
import { OpsServer } from '../../../modules/health/ops-server';
import { HealthProbesService } from '../../../modules/health/services/health-probes.service';
import {
  integerFromEnv,
  opsPortFromEnv,
  shutdownDeadlineMs,
  shutdownRole,
} from '../bootstrap';

const order: string[] = [];
let readyzDuringTeardown: number | undefined;
let opsBase = '';

@Injectable()
class Consumer implements OnModuleDestroy {
  async onModuleDestroy(): Promise<void> {
    readyzDuringTeardown = (await fetch(`${opsBase}/readyz`)).status;
    order.push('consumer');
  }
}

@Injectable()
class Connection implements OnApplicationShutdown {
  onApplicationShutdown(): void {
    order.push('connection');
  }
}

describe('shutdownRole', () => {
  beforeEach(() => {
    order.length = 0;
    readyzDuringTeardown = undefined;
  });

  async function boot() {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OpsServer,
        Consumer,
        Connection,
        {
          provide: HealthProbesService,
          useValue: {
            report: () => Promise.resolve({ status: 'ok', degraded: [] }),
          },
        },
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    const port = await app.get(OpsServer).listen(0, '127.0.0.1');
    opsBase = `http://127.0.0.1:${port}`;
    return app;
  }

  it('stops accepting before consumers and connections are torn down', async () => {
    const app = await boot();
    expect((await fetch(`${opsBase}/readyz`)).status).toBe(200);

    let readyzWhileDraining: number | undefined;
    await shutdownRole(app, [
      async () => {
        readyzWhileDraining = (await fetch(`${opsBase}/readyz`)).status;
        order.push('listeners');
      },
    ]);

    expect(readyzWhileDraining).toBe(503);
    expect(readyzDuringTeardown).toBe(503);
    expect(order).toEqual(['listeners', 'consumer', 'connection']);
  });

  // #41: SIGTERM with an RPC in flight: the call completes, a new
  // connection is refused, and only then are consumers and connections
  // torn down.
  it('lets an in-flight RPC finish before teardown, and accepts no new call', async () => {
    const app = await boot();
    let release!: () => void;
    let started!: () => void;
    const inHandler = new Promise<void>((r) => (started = r));
    const listener = new RpcListener(
      connectNodeAdapter({
        routes: (router: ConnectRouter) =>
          router.service(HealthService, {
            async check() {
              started();
              await new Promise<void>((r) => (release = r));
              order.push('rpc-finished');
              return { status: 'ok' };
            },
          }),
      }) as RpcRequestHandler,
    );
    const port = await listener.listen(0, '127.0.0.1');
    const client = createClient(
      HealthService,
      createGrpcTransport({ baseUrl: `http://127.0.0.1:${port}` }),
    );
    const inFlight = client.check({});
    await inHandler;

    const shutdown = shutdownRole(app, [() => listener.close()]);
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual([]);
    await expect(
      fetch(`http://127.0.0.1:${port}/${HealthService.typeName}/Check`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    ).rejects.toThrow();

    release();
    await expect(inFlight).resolves.toMatchObject({ status: 'ok' });
    await shutdown;
    expect(order).toEqual(['rpc-finished', 'consumer', 'connection']);
  });

  it('flushes telemetry last, after the drain and teardown', async () => {
    const app = await boot();
    await shutdownRole(
      app,
      [
        () => {
          order.push('listeners');
          return Promise.resolve();
        },
      ],
      {
        flush: () => {
          order.push('flush');
          return Promise.resolve();
        },
      },
    );
    expect(order).toEqual(['listeners', 'consumer', 'connection', 'flush']);
  });

  it('still completes when the telemetry flush fails', async () => {
    const app = await boot();
    await expect(
      shutdownRole(app, [], {
        flush: () => Promise.reject(new Error('collector unreachable')),
      }),
    ).resolves.toBeUndefined();
    expect(order).toEqual(['consumer', 'connection']);
  });

  it('bounds the drain so a stuck listener cannot block teardown', async () => {
    const app = await boot();
    await shutdownRole(app, [() => new Promise<void>(() => undefined)], 20);
    expect(order).toEqual(['consumer', 'connection']);
  });

  it('closes an ops listener opened before boot only after teardown', async () => {
    const app = await boot();
    const early = new OpsServer();
    const port = await early.listen(0, '127.0.0.1');
    early.attach(app.get(HealthProbesService));
    const url = `http://127.0.0.1:${port}`;
    let earlyDuringTeardown: number | undefined;
    const original = Reflect.get(Consumer.prototype, 'onModuleDestroy') as (
      this: Consumer,
    ) => Promise<void>;
    Consumer.prototype.onModuleDestroy = async function (this: Consumer) {
      earlyDuringTeardown = (await fetch(`${url}/readyz`)).status;
      return original.call(this) as Promise<void>;
    };
    try {
      await shutdownRole(app, [], { ops: early });
    } finally {
      Consumer.prototype.onModuleDestroy = original;
    }
    expect(earlyDuringTeardown).toBe(503);
    await expect(fetch(`${url}/livez`)).rejects.toThrow();
  });
});

describe('shutdown limits', () => {
  it('gives the worker longer than the request-serving roles', () => {
    expect(shutdownDeadlineMs('worker', {})).toBeGreaterThan(
      shutdownDeadlineMs('public', {}),
    );
    expect(shutdownDeadlineMs('public', { SHUTDOWN_TIMEOUT_MS: '7000' })).toBe(
      7000,
    );
  });

  it('reads the ops port before config is validated', () => {
    expect(opsPortFromEnv({})).toBe(9464);
    expect(opsPortFromEnv({ OPS_PORT: '9500' })).toBe(9500);
  });

  it('keeps the default for an invalid raw value instead of failing silently into NaN', () => {
    // Arrange
    const env = { SHUTDOWN_TIMEOUT_MS: '20s', OPS_PORT: '70000' };

    // Act / Assert: the default applies (and a config-invalid warning is logged)
    expect(shutdownDeadlineMs('public', env)).toBe(20_000);
    expect(opsPortFromEnv(env)).toBe(9464);
    expect(integerFromEnv({ X: '-1' }, 'X', 5, 1)).toBe(5);
    expect(integerFromEnv({ X: '3' }, 'X', 5, 1)).toBe(3);
  });
});
