import type { MessageInitShape } from '@bufbuild/protobuf';
import type { ServiceImpl } from '@connectrpc/connect';
import { Public } from '../../../transport/http/decorators/public.decorator';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import {
  HealthService,
  type HealthCheckResponseSchema,
} from '../../../gen/health/v1/health_pb';

/**
 * Implements tropis.health.v1.HealthService (proto/health/v1/health.proto) on
 * every listener, so a probe against any port proves that listener is up.
 * It reports liveness of the RPC server only; the dependencies are
 * /readyz on the ops port. The standard grpc.health.v1.Health is served next to it by
 * the RpcServer.
 *
 * Try it:
 *   grpcurl -plaintext localhost:50051 tropis.health.v1.HealthService/Check
 */
@Public()
@RpcService(HealthService, { tiers: ['public', 'admin', 'internal'] })
export class HealthRpcController implements ServiceImpl<typeof HealthService> {
  check(): MessageInitShape<typeof HealthCheckResponseSchema> {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }
}
