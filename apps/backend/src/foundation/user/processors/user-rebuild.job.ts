import { Inject, Injectable } from '@nestjs/common';
import {
  CapabilityDisabledError,
  CapabilityUnavailableError,
} from '../../../infrastructure/capability';
import {
  LOCK,
  type Lease,
  type LockPort,
} from '../../../infrastructure/lock/lock.port';
import { AppError } from '../../../kernel/errors/app-error';
import type { TenantId } from '../../../kernel/keyspace';
import { JobHandler } from '../../../infrastructure/jobs/job-handler.decorator';
import type {
  JobContext,
  JobProcessor,
} from '../../../infrastructure/jobs/jobs.port';
import { createLogger } from '../../../kernel/observability/logger';
import {
  QUEUE_PROJECTION_REBUILD,
  REBUILD_LEASE,
  REBUILD_LEASE_TTL_MS,
  REBUILD_PAGE_SIZE,
} from '../constants/user-rebuild.constants';
import { USER_SEARCH_MAPPING } from '../../user-directory/constants/user-directory.constants';
import { UserProjectionService } from '../services/user-projection.service';
import {
  UserRebuildService,
  type RebuildPage,
} from '../services/user-rebuild.service';

/**
 * Rewrites one page of a read model, through the same code an event runs, and
 * queues the next page. Deleted users are in the pages too, so what is left of
 * them is purged.
 */
@Injectable()
@JobHandler(QUEUE_PROJECTION_REBUILD)
export class UserRebuildJob implements JobProcessor {
  private readonly logger = createLogger('user');

  constructor(
    private readonly projection: UserProjectionService,
    private readonly rebuilds: UserRebuildService,
    @Inject(LOCK) private readonly lock: LockPort,
  ) {}

  async process({
    data,
    tenantId: tenant,
    signal,
  }: JobContext<RebuildPage>): Promise<void> {
    if (!tenant) throw new AppError('TENANT_REQUIRED');
    const lease = await this.lease(tenant, data);
    try {
      await this.writePage(tenant, data, signal);
    } finally {
      // Not worth failing a written page for: the lease ends by itself.
      await lease
        ?.release()
        .catch((err: unknown) =>
          this.logger.warn(
            'rebuild-lease-not-released',
            'Projection rebuild: lease not released; it expires by itself',
            { tenantId: tenant, 'rebuild.run': data.run },
            err,
          ),
        );
    }
  }

  /** The tenant's turn; undefined when locks are switched off. */
  private async lease(
    tenant: TenantId,
    page: RebuildPage,
  ): Promise<Lease | undefined> {
    let lease: Lease | null;
    try {
      lease = await this.lock.acquire(
        REBUILD_LEASE.forTenant(tenant, page.projection),
        REBUILD_LEASE_TTL_MS,
      );
    } catch (err) {
      if (err instanceof CapabilityDisabledError) return undefined;
      throw err;
    }
    // Unavailable, not failed: the job waits its turn without spending an
    // attempt (bullmq-workers.service.ts).
    if (!lease) throw new CapabilityUnavailableError('rebuild-lease');
    return lease;
  }

  private async publish({ projection, run, allOf }: RebuildPage) {
    const attributes = { 'rebuild.projection': projection, 'rebuild.run': run };
    if (allOf !== USER_SEARCH_MAPPING.version) {
      // A release came in between: its version has only the later pages.
      this.logger.warn(
        'rebuild-outdated',
        'Projection rebuild ran across a release and is not published; start it again',
        attributes,
      );
      return;
    }
    await this.projection.publishRebuilt(projection);
    this.logger.info(
      'rebuild-all-done',
      'Projection rebuild: every tenant done',
      attributes,
    );
  }

  private async writePage(
    tenant: TenantId,
    data: RebuildPage,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const ids = await this.projection.rebuildPage(
      data.projection,
      tenant,
      data.after,
      REBUILD_PAGE_SIZE,
      signal,
    );
    const more = ids.length === REBUILD_PAGE_SIZE;
    this.logger.info(
      more ? 'rebuild-page-done' : 'rebuild-done',
      more
        ? 'Projection rebuild: page written, next one queued'
        : 'Projection rebuild: tenant done',
      {
        tenantId: tenant,
        'rebuild.projection': data.projection,
        'rebuild.run': data.run,
        'rebuild.users': ids.length,
      },
    );
    if (more) {
      await this.rebuilds.enqueue(tenant, { ...data, after: ids.at(-1) });
    } else if (data.allOf !== undefined) {
      if (await this.rebuilds.startNext(tenant, data)) return;
      await this.publish(data);
    }
  }
}
