import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { JOBS, type JobsPort } from '../../../infrastructure/jobs/jobs.port';
import type { TenantId } from '../../../kernel/keyspace';
import { AppError } from '../../../kernel/errors';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../../../kernel/tenant/tenant-directory.port';
import { USER_SEARCH_MAPPING } from '../../user-directory/constants/user-directory.constants';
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
  /**
   * Set when the run is for every tenant, one after the other: the mapping
   * version it fills, which is served when the last tenant is done.
   */
  allOf?: number;
}

/**
 * Queues rebuilds of the read models of the user store. The chain of page
 * jobs is the checkpoint: a crash or an outage retries one page and goes on
 * from there. A run over every tenant is one chain too, so its last page is the
 * moment when all of it is written.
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
    const run = randomUUID();
    if (tenant) {
      await this.enqueue(tenant, { projection, run });
      return 1;
    }
    const tenants = await this.tenants.listIds();
    const allOf = USER_SEARCH_MAPPING.version;
    const first = nextOf(tenants);
    if (first) await this.enqueue(first, { projection, run, allOf });
    return tenants.length;
  }

  /** Queues the tenant that comes after `done` in the run; false when it was the last. */
  async startNext(done: TenantId, page: RebuildPage): Promise<boolean> {
    const next = nextOf(await this.tenants.listIds(), done);
    if (next) await this.enqueue(next, { ...page, after: undefined });
    return next !== undefined;
  }

  /** The job id names the page, so a retried page queues the next one once. */
  async enqueue(tenant: TenantId, page: RebuildPage): Promise<void> {
    await this.jobs.enqueue(
      tenant,
      QUEUE_PROJECTION_REBUILD,
      REBUILD_PAGE_JOB,
      page,
      { jobId: `rebuild-${page.run}-${tenant}-${page.after ?? 'start'}` },
    );
  }
}

/** The smallest id after `done`: a tenant added meanwhile changes nothing. */
const nextOf = (
  tenants: readonly TenantId[],
  done?: TenantId,
): TenantId | undefined =>
  [...tenants].sort().find((id) => done === undefined || id > done);
