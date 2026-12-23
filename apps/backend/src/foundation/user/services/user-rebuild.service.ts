import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { JOBS, type JobsPort } from '../../../infrastructure/jobs/jobs.port';
import type { TenantId } from '../../../kernel/keyspace';
import { runInTenant } from '../../../kernel/tenant/tenant.context';
import { AppError } from '../../../kernel/errors';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../../../kernel/tenant/tenant-directory.port';
import type { RebuildableProjection } from '../constants/user-effects.constants';
import {
  QUEUE_PROJECTION_REBUILD,
  REBUILD_PAGE_JOB,
} from '../constants/user-rebuild.constants';

/** One page of a rebuild: the users after `after`, in the job's tenant. */
export interface RebuildPage {
  projection: RebuildableProjection;
  /** Identifies the run in the logs and keeps its job ids apart. */
  run: string;
  after?: string;
}

/**
 * Queues rebuilds of the read models of the user store. The chain of page
 * jobs is the checkpoint: a crash or an outage retries one page and goes on
 * from there.
 */
@Injectable()
export class UserRebuildService {
  constructor(
    @Inject(JOBS) private readonly jobs: JobsPort,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
  ) {}

  /** Queues the first page of `tenant`, or of every tenant; how many it queued. */
  async start(
    projection: RebuildableProjection,
    tenant?: TenantId,
  ): Promise<number> {
    if (tenant && !(await this.tenants.find(tenant))) {
      throw new AppError('TENANT_NOT_FOUND');
    }
    const tenants = tenant ? [tenant] : await this.tenants.listIds();
    const run = randomUUID();
    for (const id of tenants) await this.enqueue(id, { projection, run });
    return tenants.length;
  }

  /** The job id names the page, so a retried page queues the next one once. */
  async enqueue(tenant: TenantId, page: RebuildPage): Promise<void> {
    await runInTenant(tenant, () =>
      this.jobs.enqueue(QUEUE_PROJECTION_REBUILD, REBUILD_PAGE_JOB, page, {
        jobId: `rebuild-${page.run}-${tenant}-${page.after ?? 'start'}`,
      }),
    );
  }
}
