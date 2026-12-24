import { Module } from '@nestjs/common';
import { MembershipGraphAdminModule } from '../../features/membership-graph/membership-graph-admin.module';
import { MetricsExportAdminModule } from '../../features/metrics-export/metrics-export-admin.module';
import { PointsAdminModule } from '../../features/points/points-admin.module';
import { ApiKeysAdminModule } from '../../foundation/api-keys/api-keys-admin.module';
import { TokenVerifierModule } from '../../foundation/auth/token-verifier.module';
import { HealthRpcModule } from '../../foundation/health/health-rpc.module';
import { OpsAdminModule } from '../../foundation/ops/ops-admin.module';
import { TenantAdminModule } from '../../foundation/tenant/tenant-admin.module';
import { UserAdminModule } from '../../foundation/user/user-admin.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { CoreModule } from '../shared/core.module';

/**
 * Admin role: the admin-tier RPC listener only, which the console calls.
 * Apart from the public role, so that it can sit behind a VPN or an
 * identity-aware proxy, and a flood of the public API leaves it answering. It
 * checks tokens; people sign in through the public role.
 */
@Module({
  imports: [
    CoreModule,
    TokenVerifierModule,
    RpcModule.forRoot(),
    HealthRpcModule,

    UserAdminModule,
    TenantAdminModule,
    ApiKeysAdminModule,
    OpsAdminModule,

    MembershipGraphAdminModule,
    PointsAdminModule,
    MetricsExportAdminModule,
  ],
})
export class AdminModule {}
