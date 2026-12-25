import { ConfigService } from '@nestjs/config';
import { corsOriginList } from '../../config/cors.constants';
import { grpcReflectionEnabled } from '../../config/grpc-reflection';
import { mutualTls } from '../../infrastructure/connections/tls';
import { RpcServer } from '../../transport/rpc/rpc-server.service';
import type { Surface } from './bootstrap';

/**
 * The RPC listeners a role opens. Port-level tier separation: the public port
 * (RPC_PUBLIC_PORT) has no route to any proto/**\/internal/** or
 * proto/**\/admin/** service; the admin port (RPC_ADMIN_PORT) serves only the
 * latter, on its own hostname, which can be kept off the internet; the internal
 * port (RPC_INTERNAL_PORT) is reachable only in-cluster and its handlers
 * still require x-service-token.
 */
export function rpcSurface(tiers: {
  public?: boolean;
  admin?: boolean;
  internal?: boolean;
}): Surface {
  return async (app, listening) => {
    const config = app.get(ConfigService);
    // Only the internal tier has callers who can hold a certificate.
    const mtlsDir = tiers.internal && config.get<string>('MTLS_DIR');
    const reflection = grpcReflectionEnabled(
      config.getOrThrow<string>('NODE_ENV'),
      config.getOrThrow<boolean>('GRPC_REFLECTION'),
    );
    const server = app.get(RpcServer);
    const rpc = await server.start({
      publicPort: tiers.public
        ? config.getOrThrow<number>('RPC_PUBLIC_PORT')
        : undefined,
      adminPort: tiers.admin
        ? config.getOrThrow<number>('RPC_ADMIN_PORT')
        : undefined,
      internalPort: tiers.internal
        ? config.getOrThrow<number>('RPC_INTERNAL_PORT')
        : undefined,
      internalTls: mtlsDir ? mutualTls(mtlsDir) : undefined,
      reflection,
      // Browsers call the first two; the internal role has no origins to name.
      corsOrigins:
        tiers.public || tiers.admin
          ? corsOriginList(config.getOrThrow<string>('CORS_ORIGIN'))
          : [],
      maxInFlight: config.getOrThrow<number>('RPC_MAX_IN_FLIGHT'),
      maxStreams: config.getOrThrow<number>('RPC_MAX_STREAMS'),
      maxStreamsPerAddress: config.getOrThrow<number>(
        'RPC_MAX_STREAMS_PER_ADDRESS',
      ),
      streamLifetimeMs: config.getOrThrow<number>('RPC_STREAM_MAX_LIFETIME_MS'),
    });
    listening.rpcPublicPort = rpc.publicPort;
    listening.rpcAdminPort = rpc.adminPort;
    listening.rpcInternalPort = rpc.internalPort;
    listening.rpcReflection = reflection;
    return () => server.stop();
  };
}
