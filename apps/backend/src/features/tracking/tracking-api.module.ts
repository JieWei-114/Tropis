import { Module } from '@nestjs/common';
import { SignatureGuard } from '../../transport/http/guards/signature.guard';
import { DedupModule } from '../../infrastructure/dedup/dedup.module';
import { RateLimitModule } from '../../infrastructure/ratelimit/ratelimit.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { RequestSignaturesModule } from '../../infrastructure/crypto/request-signatures.module';
import { ApiKeysModule } from '../../foundation/api-keys/api-keys.module';
import { TenantDirectoryModule } from '../../foundation/tenant/tenant-directory.module';
import { TrackingController } from './controllers/tracking.controller';
import { TrackingRpcController } from './controllers/tracking.rpc.controller';
import { TrackingModule } from './tracking.module';

/** REST ingest /api/v1/track* and the public TrackingService RPC. */
@Module({
  imports: [
    TrackingModule,
    RpcModule.forRoot(),
    DedupModule.forRoot(),
    RateLimitModule.forRoot(),
    RequestSignaturesModule.forRoot(),
    ApiKeysModule,
    TenantDirectoryModule,
  ],
  controllers: [TrackingController],
  providers: [
    TrackingRpcController,
    // For @RequireSignature() on POST /v1/track/secure (docs/api-conventions.md)
    SignatureGuard,
  ],
})
export class TrackingApiModule {}
