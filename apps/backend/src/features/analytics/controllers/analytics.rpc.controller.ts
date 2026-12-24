import type { MessageInitShape } from '@bufbuild/protobuf';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import type { AnalyticsEventType } from '@tropis/shared';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { AnalyticsService } from '../services/analytics.service';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import {
  ANALYTICS_RESOURCE,
  EVENTS_PAGE_SIZE,
  MAX_EVENTS_PAGE_SIZE,
  MAX_MINUTES,
} from '../constants/analytics.constants';
import { AppError } from '../../../kernel/errors';
import {
  decodePageToken,
  encodeKeysetPageToken,
} from '../../../kernel/pagination';
import type { EventPosition } from '../interfaces/analytics.interface';
import {
  AnalyticsTransformer,
  type EventResponse,
  type MinutelyStatsResponse,
  type StatsResponse,
} from '../transformers/analytics.transformer';
import {
  AnalyticsService as AnalyticsServiceDesc,
  type CreateEventRequest,
  type ListEventsRequest,
  type ListEventsResponseSchema,
  type MinutelyStatsRequest,
  type RecentRequest,
  type RecentResponseSchema,
  type StatsRequest,
} from '../../../gen/analytics/v1/analytics_pb';

/** The metadata document; the contract bounds its length, not its shape. */
function jsonObject(text: string): Record<string, unknown> {
  if (!text) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Not JSON at all: refused below like any other non-object.
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw AppError.validation([
    { field: 'metadata', description: 'metadata must be a JSON object' },
  ]);
}

/** The position in a page token: `<ts>_<event id>`; undefined on page one. */
function positionOf(pageToken: string): EventPosition | undefined {
  if (!pageToken) return undefined;
  const token = decodePageToken(pageToken);
  const after = token && 'keyset' in token ? token.keyset.after : '';
  const [, ts, eventId] = /^(\d{1,15})_(.+)$/.exec(after) ?? [];
  if (!eventId) {
    throw AppError.validation([
      { field: 'page_token', description: 'page_token is not valid' },
    ]);
  }
  return { ts: Number(ts), eventId };
}

/**
 * Implements tropis.analytics.v1.AnalyticsService
 * (proto/analytics/v1/analytics.proto).
 *
 * Every method requires a valid token and an `analytics` permission: `read`
 * for the queries, `write` for CreateEvent. The tenant comes from the
 * verified token, never from a default.
 *
 * Try it:
 *   grpcurl -plaintext -H "authorization: Bearer $TOKEN" \
 *     -d '{"event_type":"page_view","user_id":"user-123","metadata":"{\"page\":\"/home\"}"}' \
 *     localhost:50051 tropis.analytics.v1.AnalyticsService/CreateEvent
 */
@RpcService(AnalyticsServiceDesc)
export class AnalyticsRpcController implements ServiceImpl<
  typeof AnalyticsServiceDesc
> {
  constructor(
    private readonly analyticsService: AnalyticsService,
    private readonly authz: RpcAuthzService,
  ) {}

  @Authorize(ANALYTICS_RESOURCE, 'write')
  async createEvent(
    req: CreateEventRequest,
    ctx: HandlerContext,
  ): Promise<EventResponse> {
    const caller = this.authz.caller(ctx);
    const event = await this.analyticsService.create(caller.tenantId, {
      eventType: req.eventType as AnalyticsEventType,
      userId: req.userId,
      metadata: jsonObject(req.metadata),
      idempotencyKey: req.idempotencyKey || undefined,
    });
    return AnalyticsTransformer.toRpcEvent(event);
  }

  @Authorize(ANALYTICS_RESOURCE, 'read')
  async getStats(
    _req: StatsRequest,
    ctx: HandlerContext,
  ): Promise<StatsResponse> {
    const caller = this.authz.caller(ctx);
    return AnalyticsTransformer.toRpcStats(
      await this.analyticsService.getStats(caller.tenantId),
    );
  }

  @Authorize(ANALYTICS_RESOURCE, 'read')
  async getRecent(
    _req: RecentRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof RecentResponseSchema>> {
    const caller = this.authz.caller(ctx);
    const events = await this.analyticsService.getRecent(caller.tenantId);
    return { events: events.map((e) => AnalyticsTransformer.toRpcEvent(e)) };
  }

  @Authorize(ANALYTICS_RESOURCE, 'read')
  async listEvents(
    req: ListEventsRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof ListEventsResponseSchema>> {
    const caller = this.authz.caller(ctx);
    const { events, next } = await this.analyticsService.listEvents(
      caller.tenantId,
      {
        eventType: req.eventType || undefined,
        userId: req.userId || undefined,
      },
      RpcAuthzService.clampLimit(
        req.pageSize,
        EVENTS_PAGE_SIZE,
        MAX_EVENTS_PAGE_SIZE,
      ),
      positionOf(req.pageToken),
    );
    return {
      events: events.map((e) => AnalyticsTransformer.toRpcEvent(e)),
      nextPageToken: next
        ? encodeKeysetPageToken({
            after: `${next.ts}_${next.eventId}`,
            served: 0,
          })
        : '',
    };
  }

  @Authorize(ANALYTICS_RESOURCE, 'read')
  async getMinutelyStats(
    req: MinutelyStatsRequest,
    ctx: HandlerContext,
  ): Promise<MinutelyStatsResponse> {
    const caller = this.authz.caller(ctx);
    const rows = await this.analyticsService.getMinutelyStats(
      caller.tenantId,
      RpcAuthzService.clampLimit(req.minutes, 60, MAX_MINUTES),
    );
    return AnalyticsTransformer.toRpcMinutely(rows);
  }
}
