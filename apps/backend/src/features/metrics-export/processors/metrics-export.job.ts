import { Injectable } from '@nestjs/common';
import { JobHandler } from '../../../infrastructure/jobs/job-handler.decorator';
import type {
  JobContext,
  JobProcessor,
} from '../../../infrastructure/jobs/jobs.port';
import { AppError } from '../../../kernel/errors/app-error';
import {
  JOB_DELETE_FILE,
  METRICS_EXPORT_QUEUE_NAME,
} from '../constants/metrics-export.constants';
import { MetricsExportMakerService } from '../services/metrics-export-maker.service';

@Injectable()
@JobHandler(METRICS_EXPORT_QUEUE_NAME)
export class MetricsExportJob implements JobProcessor {
  constructor(private readonly maker: MetricsExportMakerService) {}

  async process({
    name,
    data: { exportId },
    tenantId,
    attemptsMade,
    signal,
  }: JobContext<{ exportId: string }>): Promise<void> {
    if (!tenantId) throw new AppError('TENANT_REQUIRED');
    if (name === JOB_DELETE_FILE) {
      await this.maker.deleteFile(tenantId, exportId);
    } else {
      await this.maker.make(tenantId, exportId, attemptsMade, signal);
    }
  }
}
