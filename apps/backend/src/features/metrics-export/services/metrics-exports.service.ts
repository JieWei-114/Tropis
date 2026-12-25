import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { JOBS, type JobsPort } from '../../../infrastructure/jobs/jobs.port';
import {
  OBJECTS,
  type ObjectsPort,
} from '../../../infrastructure/objects/objects.port';
import { AppError } from '../../../kernel/errors/app-error';
import type { TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  EXPORT_LINK_TTL_S,
  EXPORT_MAX_DAYS,
  EXPORT_RETENTION_MS,
  JOB_MAKE_EXPORT,
  METRICS_EXPORT_QUEUE_NAME,
  type ExportMetric,
} from '../constants/metrics-export.constants';
import { MetricsExportsRepository } from '../repositories/metrics-exports.repository';
import type { IMetricsExport } from '../interfaces/metrics-export.interface';
import { exportFileKey, exportFileName } from '../utils/export-file';

export interface MetricsExportCommand {
  tenantId: TenantId;
  actorId: string;
  metric: ExportMetric;
  firstDay: string;
  lastDay: string;
  idempotencyKey: string;
}

const DAY_MS = 24 * 3600_000;

/** Asks for exports and hands them out; the worker makes them. */
@Injectable()
export class MetricsExportsService {
  private readonly logger = createLogger('metrics-export');

  constructor(
    private readonly exports: MetricsExportsRepository,
    @Inject(JOBS) private readonly jobs: JobsPort,
    @Inject(OBJECTS) private readonly objects: ObjectsPort,
  ) {}

  async create(command: MetricsExportCommand): Promise<IMetricsExport> {
    const { tenantId, metric, firstDay, lastDay } = command;
    assertPeriod(firstDay, lastDay);
    const now = new Date();
    const made = await this.exports.createOnce(tenantId, {
      requestId: command.idempotencyKey || randomUUID(),
      metric,
      firstDay,
      lastDay,
      status: 'pending',
      createdBy: command.actorId,
      createdAt: now,
      expireAt: new Date(now.getTime() + EXPORT_RETENTION_MS),
    });
    if (
      made.metric !== metric ||
      made.firstDay !== firstDay ||
      made.lastDay !== lastDay
    ) {
      throw AppError.validation([
        {
          field: 'idempotency_key',
          description: 'This key was used for another export',
        },
      ]);
    }
    const { id } = made;
    // On a repeat too: the first request may have ended before this line. The
    // id keeps it one job.
    if (made.status === 'pending') {
      await this.jobs.enqueue(
        tenantId,
        METRICS_EXPORT_QUEUE_NAME,
        JOB_MAKE_EXPORT,
        { exportId: id },
        { jobId: `make-${id}` },
      );
    }
    this.logger.info('requested', 'Metrics export requested', {
      tenantId,
      'user.id': command.actorId,
      'export.id': id,
      'export.metric': metric,
    });
    return made;
  }

  /** The export and, once ready, a link to its file. */
  async get(
    tenantId: TenantId,
    id: string,
  ): Promise<{ export: IMetricsExport; downloadUrl: string }> {
    const found = await this.exports.findExport(tenantId, id);
    // MongoDB takes up to a minute to delete an expired row.
    if (!found || found.expireAt.getTime() <= Date.now()) {
      throw new AppError('NOT_FOUND', { detail: 'No such export' });
    }
    if (found.status !== 'ready') return { export: found, downloadUrl: '' };
    const downloadUrl = await this.objects.presignedGet(
      tenantId,
      exportFileKey(id),
      EXPORT_LINK_TTL_S,
      { contentDisposition: `attachment; filename="${exportFileName(found)}"` },
    );
    return { export: found, downloadUrl };
  }
}

function assertPeriod(firstDay: string, lastDay: string): void {
  const [first, last] = [firstDay, lastDay].map((day) => {
    const at = new Date(`${day}T00:00:00Z`);
    // 2026-02-30 is read as 2 March, or not at all.
    return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day)
      ? at.getTime()
      : undefined;
  });
  const fail = (field: string, description: string) =>
    AppError.validation([{ field, description }]);
  if (first === undefined) throw fail('first_day', 'first_day is not a day');
  if (last === undefined) throw fail('last_day', 'last_day is not a day');
  if (last < first) throw fail('last_day', 'last_day is before first_day');
  if ((last - first) / DAY_MS >= EXPORT_MAX_DAYS) {
    throw fail('last_day', `At most ${EXPORT_MAX_DAYS} days in one export`);
  }
}
