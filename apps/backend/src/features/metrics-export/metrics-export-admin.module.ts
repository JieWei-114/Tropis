import { Module } from '@nestjs/common';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { MetricsAdminRpcController } from './controllers/metrics-admin.rpc.controller';
import { MetricsExportStoreModule } from './metrics-export-store.module';
import { MetricsExportsService } from './services/metrics-exports.service';

/** Asking for exports: the admin-tier MetricsAdminService RPC (admin role). */
@Module({
  imports: [MetricsExportStoreModule, RpcModule.forRoot()],
  providers: [MetricsExportsService, MetricsAdminRpcController],
})
export class MetricsExportAdminModule {}
