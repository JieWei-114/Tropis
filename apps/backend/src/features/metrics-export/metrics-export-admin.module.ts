import { Module } from '@nestjs/common';
import { importWhenSelected } from '../../infrastructure/capability/conditional-import';
import { WarehouseModule } from '../../infrastructure/warehouse/warehouse.module';
import { RpcModule } from '../../transport/rpc/rpc.module';
import { MetricsAdminRpcController } from './controllers/metrics-admin.rpc.controller';
import { MetricsExportStoreModule } from './metrics-export-store.module';
import { MetricsExportsService } from './services/metrics-exports.service';

/** Asking for exports: the admin-tier MetricsAdminService RPC (admin role). */
@Module({
  imports: [
    MetricsExportStoreModule,
    RpcModule.forRoot(),
    // Only to say that there is none (GetStack), so the console offers no
    // export. Where there is one, this role may not reach it: the worker does.
    importWhenSelected(
      'WAREHOUSE_ADAPTER',
      'disabled',
      'disabled',
      WarehouseModule.forRoot(),
    ),
  ],
  providers: [MetricsExportsService, MetricsAdminRpcController],
})
export class MetricsExportAdminModule {}
