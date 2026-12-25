import { Inject, Injectable } from '@nestjs/common';
import {
  CapabilityDisabledError,
  isInfraFailure,
} from '../../../infrastructure/capability';
import {
  JobInterruptedError,
  JOBS,
  type JobsPort,
} from '../../../infrastructure/jobs/jobs.port';
import {
  OBJECTS,
  type ObjectsPort,
} from '../../../infrastructure/objects/objects.port';
import {
  WAREHOUSE,
  type WarehousePort,
} from '../../../infrastructure/warehouse/warehouse.port';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  EXPORT_ATTEMPTS,
  EXPORT_MAX_ROWS,
  EXPORT_WAIT_MAX_MS,
  JOB_DELETE_FILE,
  METRIC_TABLES,
  METRICS_EXPORT_QUEUE_NAME,
} from '../constants/metrics-export.constants';
import { MetricsExportsRepository } from '../repositories/metrics-exports.repository';
import type { IMetricsExport } from '../interfaces/metrics-export.interface';
import { exportFileKey, toCsv } from '../utils/export-file';

/**
 * Makes an export's file, and deletes it when the export expires. Trying again
 * writes the same file. While the lake cannot be reached the export stays
 * pending: such a failure spends no attempt (bullmq-workers.service.ts), and
 * ends the export only after EXPORT_WAIT_MAX_MS.
 */
@Injectable()
export class MetricsExportMakerService {
  private readonly logger = createLogger('metrics-export');

  constructor(
    private readonly exports: MetricsExportsRepository,
    @Inject(WAREHOUSE) private readonly warehouse: WarehousePort,
    @Inject(OBJECTS) private readonly objects: ObjectsPort,
    @Inject(JOBS) private readonly jobs: JobsPort,
  ) {}

  async deleteFile(tenantId: TenantId, exportId: string): Promise<void> {
    await this.objects.delete(tenantId, exportFileKey(exportId));
  }

  async make(
    tenantId: TenantId,
    exportId: string,
    attemptsMade: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const wanted = await this.exports.findExport(tenantId, exportId);
    if (wanted?.status !== 'pending') return;
    try {
      await this.write(tenantId, wanted, signal);
    } catch (err) {
      // Runs again elsewhere, even on its last attempt.
      if (signal?.reason instanceof JobInterruptedError) throw err;
      const over = isInfraFailure(err)
        ? Date.now() - wanted.createdAt.getTime() >= EXPORT_WAIT_MAX_MS
        : attemptsMade + 1 >= EXPORT_ATTEMPTS;
      if (!over && !(err instanceof CapabilityDisabledError)) throw err;
      await this.exports.finish(tenantId, exportId, { status: 'failed' });
      this.logger.error('failed', 'Metrics export failed', err, {
        tenantId,
        'export.id': exportId,
        'export.metric': wanted.metric,
      });
    }
  }

  private async write(
    tenantId: TenantId,
    wanted: IMetricsExport,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const { id } = wanted;
    const { columns, dayColumn } = METRIC_TABLES[wanted.metric];
    const rows = await this.warehouse.read(
      tenantId,
      {
        table: `gold.${wanted.metric}`,
        columns,
        dayColumn,
        firstDay: wanted.firstDay,
        lastDay: wanted.lastDay,
        limit: EXPORT_MAX_ROWS + 1,
      },
      signal,
    );
    // A file that silently lacks its end would be believed.
    if (rows.length > EXPORT_MAX_ROWS) {
      throw new Error(`More than ${EXPORT_MAX_ROWS} rows`);
    }
    const file = Buffer.from(toCsv(columns, rows));
    // Queued before the file exists, so none is left that nothing deletes.
    await this.jobs.enqueue(
      tenantId,
      METRICS_EXPORT_QUEUE_NAME,
      JOB_DELETE_FILE,
      { exportId: id },
      {
        jobId: `delete-${id}`,
        delayMs: Math.max(0, wanted.expireAt.getTime() - Date.now()),
      },
    );
    await this.objects.put(
      tenantId,
      exportFileKey(id),
      file,
      file.length,
      'text/csv; charset=utf-8',
    );
    await this.exports.finish(tenantId, id, {
      status: 'ready',
      rowCount: rows.length,
    });
    this.logger.info('ready', 'Metrics export ready', {
      tenantId,
      'export.id': id,
      'export.metric': wanted.metric,
      'export.rows': rows.length,
    });
  }
}
