import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { JobsModule } from '../../infrastructure/jobs/jobs.module';
import { ObjectsModule } from '../../infrastructure/objects/objects.module';
import { METRICS_EXPORT_QUEUE } from './constants/metrics-export.constants';
import { MetricsExportsRepository } from './repositories/metrics-exports.repository';
import {
  MetricsExportDoc,
  MetricsExportSchema,
} from './schemas/metrics-export.schema';

const queue = JobsModule.forFeature([METRICS_EXPORT_QUEUE]);

/** The records, the files and the queue: what both roles touch. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MetricsExportDoc.name, schema: MetricsExportSchema },
    ]),
    ObjectsModule.forRoot(),
    queue,
  ],
  providers: [MetricsExportsRepository],
  exports: [MetricsExportsRepository, ObjectsModule, queue],
})
export class MetricsExportStoreModule {}
