import { listEventContracts } from '@tropis/contracts-events';
import type { MessageInitShape } from '@bufbuild/protobuf';
import {
  timestampDate,
  timestampFromDate,
  timestampFromMs,
} from '@bufbuild/protobuf/wkt';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { Inject } from '@nestjs/common';
import { describeAudit } from '../../../common/audit/audit-details';
import {
  AuditReader,
  type AuditPeriod,
  type AuditPosition,
} from '../../../common/audit/audit-reader.service';
import type { AuditOutcome } from '../../../common/audit/audit.constants';
import { Audited } from '../../../common/audit/audited.decorator';
import {
  OpsAdminService,
  type GetStackRequest,
  type ListAuditEntriesRequest,
  type ListAuditEntriesResponseSchema,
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
import {
  decodePageToken,
  encodeKeysetPageToken,
} from '../../../kernel/pagination/page-token';
import { createLogger } from '../../../kernel/observability/logger';
import { scrubText } from '../../../kernel/observability/redaction';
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
import { UserService } from '../../user/services/user.service';
import {
  AUDIT_DEFAULT_PERIOD_MS,
  AUDIT_MAX_PERIOD_MS,
  AUDIT_PAGE_SIZE,
  AUDIT_RESOURCE,
  MAX_AUDIT_PAGE_SIZE,
  OPS_RESOURCE,
  STACK_RESOURCE,
} from '../constants/ops.constants';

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

/** The position in a page token: `<ms>_<entry id>`; undefined on page one. */
function positionOf(pageToken: string): AuditPosition | undefined {
  if (!pageToken) return undefined;
  const token = decodePageToken(pageToken);
  const after = token && 'keyset' in token ? token.keyset.after : '';
  const [, at, id] = /^(\d{1,15})_(.+)$/.exec(after) ?? [];
  if (!id) {
    throw AppError.validation([
      { field: 'page_token', description: 'page_token is not valid' },
    ]);
  }
  return { at: Number(at), id };
}

function periodOf(req: ListAuditEntriesRequest): AuditPeriod {
  const to = req.endTime ? timestampDate(req.endTime) : new Date();
  const from = req.startTime
    ? timestampDate(req.startTime)
    : new Date(to.getTime() - AUDIT_DEFAULT_PERIOD_MS);
  const length = to.getTime() - from.getTime();
  // Written so that a time which is none (NaN) is refused too.
  if (!(length > 0 && length <= AUDIT_MAX_PERIOD_MS)) {
    throw AppError.validation([
      {
        field: 'start_time',
        description: 'start_time must be before end_time, by 366 days at most',
      },
    ]);
  }
  return { from, to };
}

/**
 * tropis.ops.admin.v1.OpsAdminService: work that failed for good, of every
 * tenant, for platform operators (policy/authz.rego, resource `ops`); the audit
 * log of one tenant, for its admins (resource `audit`); and the state of the
 * stack for both.
 *
 * Why something failed is text a handler or a driver wrote, so an address in it
 * leaves here hashed, as it does in the logs.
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
    private readonly audit: AuditReader,
    private readonly users: UserService,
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
        lastError: scrubText((row.lastError ?? '').split('\n')[0]),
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
    const size = pageSize(req.pageSize);
    // One beyond the page tells whether there are more.
    const jobs = await this.jobs.deadJobs(size + 1);
    return {
      jobs: jobs.slice(0, size).map(({ failedAt, tenantId, ...job }) => ({
        ...job,
        failReason: scrubText(job.failReason),
        tenantId: tenantId ?? '',
        failTime: timestampFromDate(failedAt),
      })),
      more: jobs.length > size,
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
    if (req.topic) assertTopic(req.topic);
    const size = pageSize(req.pageSize);
    // Side by side: finding out that a topic has none takes seconds.
    const read = await Promise.all(
      (req.topic ? [req.topic] : [...TOPICS]).map((topic) =>
        this.messaging.deadMessages(topic, req.subscription || undefined, size),
      ),
    );
    const oldestFirst = read
      .flatMap(({ messages }) => messages)
      .sort((a, b) => a.failedAt.getTime() - b.failedAt.getTime());
    return {
      messages: oldestFirst.slice(0, size).map(({ failedAt, ...message }) => ({
        ...message,
        error: scrubText(message.error),
        failTime: timestampFromDate(failedAt),
      })),
      more: oldestFirst.length > size || read.some(({ more }) => more),
    };
  }

  @Authorize(OPS_RESOURCE, 'redrive')
  @Audited('ops.redrive_messages', { target: 'subscription' })
  async redriveMessages(
    req: RedriveMessagesRequest,
    ctx: HandlerContext,
  ): Promise<{ count: number }> {
    const target = [req.topic, req.subscription, req.id]
      .filter(Boolean)
      .join('/');
    describeAudit({ target });
    assertTopic(req.topic);
    const count = await this.messaging.redriveDeadMessages(
      req.topic,
      {
        ...(req.subscription && { subscription: req.subscription }),
        ...(req.id && { id: req.id }),
      },
      req.count || 1,
    );
    this.record(ctx, 'messages-redriven', { target, count });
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

  @Authorize(AUDIT_RESOURCE, 'list')
  async listAuditEntries(
    req: ListAuditEntriesRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof ListAuditEntriesResponseSchema>> {
    const { tenantId } = this.authz.caller(ctx);
    const period = periodOf(req);
    const size = RpcAuthzService.clampLimit(
      req.pageSize,
      AUDIT_PAGE_SIZE,
      MAX_AUDIT_PAGE_SIZE,
    );
    const [found, actions] = await Promise.all([
      this.audit.list(
        tenantId,
        period,
        {
          actorUserId: req.actorUserId || undefined,
          action: req.action || undefined,
          outcome: (req.outcome || undefined) as AuditOutcome | undefined,
        },
        size + 1,
        positionOf(req.pageToken),
      ),
      req.pageToken ? [] : this.audit.actions(tenantId, period),
    ]);
    const entries = found.slice(0, size);
    const people = await this.users.findManyByIds(tenantId, [
      ...new Set(entries.flatMap((e) => [e.actorUserId, e.target])),
    ]);
    const names = new Map(people.map((user) => [user.id, user.name]));
    const last = found.length > size ? entries.at(-1) : undefined;
    return {
      entries: entries.map(({ at, ...entry }) => ({
        ...entry,
        error: scrubText(entry.error),
        time: timestampFromMs(at),
        actorName: names.get(entry.actorUserId) ?? '',
        targetName: names.get(entry.target) ?? '',
      })),
      nextPageToken: last
        ? encodeKeysetPageToken({ after: `${last.at}_${last.id}`, served: 0 })
        : '',
      actions,
    };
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
