import { listEventContracts } from '@tropis/contracts-events';
import type { MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { Inject } from '@nestjs/common';
import { Audited } from '../../../common/audit/audited.decorator';
import {
  OpsAdminService,
  type GetStackRequest,
  type ListDeadJobsRequest,
  type ListDeadJobsResponseSchema,
  type ListDeadMessagesRequest,
  type ListDeadMessagesResponseSchema,
  type ListDeadOutboxRequest,
  type ListDeadOutboxResponseSchema,
  type RebuildProjectionRequest,
  type RedriveJobRequest,
  type RedriveMessagesRequest,
  type RedriveOutboxRequest,
  type SkipOutboxRequest,
  type StackSchema,
} from '../../../gen/ops/admin/v1/ops_admin_pb';
import { JOBS, type JobsPort } from '../../../infrastructure/jobs/jobs.port';
import {
  MESSAGING,
  type MessagingPort,
} from '../../../infrastructure/messaging/messaging.port';
import {
  OutboxService,
  type OutboxRowFilter,
} from '../../../infrastructure/outbox/outbox.service';
import { AppError } from '../../../kernel/errors';
import { toTenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import { serviceInfo } from '../../../kernel/observability/service-info';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import {
  requiredProbes,
  type ProbeKey,
} from '../../health/constants/health.probes';
import { HealthProbesService } from '../../health/services/health-probes.service';
import type { RebuildableProjection } from '../../user/constants/user-effects.constants';
import { UserRebuildService } from '../../user/services/user-rebuild.service';
import { OPS_RESOURCE, STACK_RESOURCE } from '../constants/ops.constants';

const pageSize = (requested: number) =>
  RpcAuthzService.clampLimit(requested, 50, 100);

/** The contract requires a target, so one of the two is set. */
function rowsOf(target: RedriveOutboxRequest['target']): OutboxRowFilter {
  return target.case === 'id'
    ? { id: target.value }
    : { aggregateId: target.value! };
}

/**
 * The topics of the event contracts, so a typo is refused instead of making a
 * new topic on the broker. Not a rule of the RPC contract: it would have to
 * change with every new event.
 */
const TOPICS = new Set(listEventContracts().map((c) => c.topic));

function assertTopic(topic: string): void {
  if (TOPICS.has(topic)) return;
  throw AppError.validation([
    {
      field: 'topic',
      description: `topic must be one of ${[...TOPICS].join(', ')}`,
    },
  ]);
}

/**
 * tropis.ops.admin.v1.OpsAdminService: work that failed for good, of every
 * tenant, for platform operators (policy/authz.rego, resource `ops`), and the
 * state of the stack for any admin.
 */
@RpcService(OpsAdminService)
export class OpsAdminRpcController implements ServiceImpl<
  typeof OpsAdminService
> {
  private readonly logger = createLogger('ops');

  constructor(
    private readonly outbox: OutboxService,
    @Inject(JOBS) private readonly jobs: JobsPort,
    @Inject(MESSAGING) private readonly messaging: MessagingPort,
    private readonly probes: HealthProbesService,
    private readonly authz: RpcAuthzService,
    private readonly rebuilds: UserRebuildService,
  ) {}

  @Authorize(OPS_RESOURCE, 'list')
  async listDeadOutbox(
    req: ListDeadOutboxRequest,
  ): Promise<MessageInitShape<typeof ListDeadOutboxResponseSchema>> {
    const [rows, totalSize] = await Promise.all([
      this.outbox.listDead(pageSize(req.pageSize)),
      this.outbox.countDead(),
    ]);
    return {
      totalSize,
      events: rows.map((row) => ({
        id: row._id.toString(),
        aggregateId: row.aggregateId,
        tenantId: row.event.tenantId ?? '',
        eventType: row.event.type,
        topic: row.topic,
        attempts: row.attempts,
        lastError: (row.lastError ?? '').split('\n')[0],
        createTime: timestampFromDate(row.createdAt ?? row.event.time),
      })),
    };
  }

  @Authorize(OPS_RESOURCE, 'redrive')
  @Audited('ops.redrive_outbox', { target: 'id' })
  async redriveOutbox(
    req: RedriveOutboxRequest,
    ctx: HandlerContext,
  ): Promise<{ count: number }> {
    const count = await this.outbox.redrive(rowsOf(req.target));
    this.record(ctx, 'outbox-redriven', { target: req.target.value, count });
    return { count };
  }

  @Authorize(OPS_RESOURCE, 'skip')
  @Audited('ops.skip_outbox', { target: 'id' })
  async skipOutbox(
    req: SkipOutboxRequest,
    ctx: HandlerContext,
  ): Promise<{ count: number }> {
    const count = await this.outbox.skip(rowsOf(req.target));
    this.record(ctx, 'outbox-skipped', { target: req.target.value, count });
    return { count };
  }

  @Authorize(OPS_RESOURCE, 'list')
  async listDeadJobs(
    req: ListDeadJobsRequest,
  ): Promise<MessageInitShape<typeof ListDeadJobsResponseSchema>> {
    const jobs = await this.jobs.deadJobs(pageSize(req.pageSize));
    return {
      jobs: jobs.map(({ failedAt, ...job }) => ({
        ...job,
        failTime: timestampFromDate(failedAt),
      })),
    };
  }

  @Authorize(OPS_RESOURCE, 'redrive')
  @Audited('ops.redrive_job', { target: 'id' })
  async redriveJob(
    req: RedriveJobRequest,
    ctx: HandlerContext,
  ): Promise<{ queue: string; jobId: string }> {
    const job = await this.jobs.redriveDeadJob(req.id);
    if (!job) {
      throw new AppError('NOT_FOUND', {
        detail: 'No dead-lettered job has this id.',
      });
    }
    this.record(ctx, 'job-redriven', { target: req.id, queue: job.queue });
    return { queue: job.queue, jobId: job.id ?? '' };
  }

  @Authorize(OPS_RESOURCE, 'list')
  async listDeadMessages(
    req: ListDeadMessagesRequest,
  ): Promise<MessageInitShape<typeof ListDeadMessagesResponseSchema>> {
    assertTopic(req.topic);
    return {
      messages: await this.messaging.deadMessages(
        req.topic,
        req.subscription,
        pageSize(req.pageSize),
      ),
    };
  }

  @Authorize(OPS_RESOURCE, 'redrive')
  @Audited('ops.redrive_messages', { target: 'subscription' })
  async redriveMessages(
    req: RedriveMessagesRequest,
    ctx: HandlerContext,
  ): Promise<{ count: number }> {
    assertTopic(req.topic);
    const count = await this.messaging.redriveDeadMessages(
      req.topic,
      req.subscription,
      req.count || 1,
    );
    this.record(ctx, 'messages-redriven', {
      target: `${req.topic}/${req.subscription}`,
      count,
    });
    return { count };
  }

  @Authorize(OPS_RESOURCE, 'rebuild')
  @Audited('ops.rebuild_projection', { target: 'projection' })
  async rebuildProjection(
    req: RebuildProjectionRequest,
    ctx: HandlerContext,
  ): Promise<{ tenantCount: number }> {
    const tenantCount = await this.rebuilds.start(
      req.projection as RebuildableProjection,
      req.tenantId ? toTenantId(req.tenantId) : undefined,
    );
    this.record(ctx, 'projection-rebuild-queued', {
      target: req.projection,
      count: tenantCount,
    });
    return { tenantCount };
  }

  @Authorize(STACK_RESOURCE, 'read')
  async getStack(
    _req: GetStackRequest,
  ): Promise<MessageInitShape<typeof StackSchema>> {
    const service = serviceInfo();
    const required = requiredProbes(service);
    const { status, details } = await this.probes.report(required);
    return {
      role: service.role,
      status,
      capabilities: Object.entries(details).map(([name, probe]) => ({
        name,
        adapter: typeof probe['adapter'] === 'string' ? probe['adapter'] : '',
        status: probe['disabled'] === true ? 'disabled' : probe.status,
        required: required.includes(name as ProbeKey),
      })),
    };
  }

  /** The audit entry says who did what; this says what came of it. */
  private record(
    ctx: HandlerContext,
    event: string,
    what: { target?: string; count?: number; queue?: string },
  ): void {
    this.logger.info(event, 'Operator action', {
      'user.id': this.authz.caller(ctx).sub,
      'ops.target': what.target,
      'ops.count': what.count,
      'ops.queue': what.queue,
    });
  }
}
