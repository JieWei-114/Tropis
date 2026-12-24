import type { INestApplicationContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RpcServer } from '../../../transport/rpc/rpc-server.service';
import type { Surface } from '../bootstrap';
import { rpcSurface } from '../rpc.surface';

const ENV: Record<string, unknown> = {
  NODE_ENV: 'production',
  GRPC_REFLECTION: false,
  RPC_PUBLIC_PORT: 50051,
  RPC_ADMIN_PORT: 50071,
  RPC_INTERNAL_PORT: 50061,
  CORS_ORIGIN: 'https://app.example.com',
  RPC_MAX_IN_FLIGHT: 256,
  RPC_MAX_STREAMS: 8,
  RPC_MAX_STREAMS_PER_ADDRESS: 2,
  RPC_STREAM_MAX_LIFETIME_MS: 1000,
};

async function open(tiers: Parameters<typeof rpcSurface>[0]) {
  const asked: string[] = [];
  const server = {
    start: jest.fn((o: Record<string, unknown>) =>
      Promise.resolve({
        publicPort: o.publicPort,
        adminPort: o.adminPort,
        internalPort: o.internalPort,
      }),
    ),
    stop: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    get: () => undefined,
    getOrThrow: (key: string) => {
      asked.push(key);
      return ENV[key];
    },
  };
  const app = {
    get: (token: unknown) =>
      token === RpcServer
        ? server
        : token === ConfigService
          ? config
          : undefined,
  } as unknown as INestApplicationContext;
  const listening: Parameters<Surface>[1] = {};
  const close = await rpcSurface(tiers)(app as never, listening);
  return {
    asked,
    server,
    listening,
    close,
    options: server.start.mock.calls[0][0],
  };
}

describe('rpcSurface', () => {
  // A listener a role did not ask for would serve that tier's services from
  // a pod whose NetworkPolicy and gateway route were written for another.
  it.each([
    ['public', 'publicPort', 50051],
    ['admin', 'adminPort', 50071],
    ['internal', 'internalPort', 50061],
  ] as const)('opens the %s listener and no other', async (tier, key, port) => {
    const { options, listening } = await open({ [tier]: true });

    const ports = ['publicPort', 'adminPort', 'internalPort'] as const;
    expect(ports.filter((p) => options[p] !== undefined)).toEqual([key]);
    expect(options[key]).toBe(port);
    expect(
      Object.values(listening).filter((v) => typeof v === 'number'),
    ).toEqual([port]);
  });

  it('answers browser origins on public and admin; internal needs no CORS_ORIGIN', async () => {
    for (const tier of ['public', 'admin']) {
      const { options } = await open({ [tier]: true });
      expect(options.corsOrigins).toContain('https://app.example.com');
    }

    const internal = await open({ internal: true });
    expect(internal.options.corsOrigins).toEqual([]);
    expect(internal.asked).not.toContain('CORS_ORIGIN');
  });

  it('stops the server on close', async () => {
    const { close, server } = await open({ public: true });
    await close?.();
    expect(server.stop).toHaveBeenCalledTimes(1);
  });
});
