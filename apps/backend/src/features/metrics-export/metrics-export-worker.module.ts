import { Module } from '@nestjs/common';
import { WarehouseModule } from '../../infrastructure/warehouse/warehouse.module';
import { MetricsExportStoreModule } from './metrics-export-store.module';
import { MetricsExportJob } from './processors/metrics-export.job';
import { MetricsExportMakerService } from './services/metrics-export-maker.service';

/** Making the files (worker role, profile `jobs`). */
@Module({
  imports: [MetricsExportStoreModule, WarehouseModule.forRoot()],
  providers: [MetricsExportMakerService, MetricsExportJob],
})
export class MetricsExportWorkerModule {}
