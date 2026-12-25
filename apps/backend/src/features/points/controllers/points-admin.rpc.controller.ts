import type { MessageInitShape } from '@bufbuild/protobuf';
import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { Audited } from '../../../common/audit/audited.decorator';
import {
  PointsAdminService,
  type GetPointsAccountRequest,
  type GrantPointsRequest,
  type ListPointsEntriesRequest,
  type ListPointsEntriesResponseSchema,
  type PointsAccountSchema,
  type PointsEntrySchema,
  type ReversePointsEntryRequest,
  type SpendPointsRequest,
} from '../../../gen/points/admin/v1/points_admin_pb';
import { AppError } from '../../../kernel/errors';
import {
  decodeOffsetPageToken,
  encodeOffsetPageToken,
  resolvePageSize,
} from '../../../kernel/pagination';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import { POINTS_RESOURCE } from '../constants/points.constants';
import { changeOf, type PointsReason } from '../domain/points-events';
import type {
  IPointsCommand,
  IPointsEntry,
} from '../interfaces/points.interface';
import { PointsLedgerService } from '../services/points-ledger.service';

type EntryShape = MessageInitShape<typeof PointsEntrySchema>;

function toMessage(entry: IPointsEntry): EntryShape {
  const { event } = entry;
  const undo = event.type === 'reversed';
  return {
    number: event.seq,
    type: event.type,
    change: changeOf(event),
    balance: entry.balance,
    reason: undo ? '' : event.reason,
    note: entry.note ?? '',
    noteErased: entry.note === null,
    undoes: undo ? event.entry : 0,
    undoneBy: entry.undoneBy ?? 0,
    createdBy: entry.actorId,
    createdAt: timestampFromDate(event.at),
  };
}

/**
 * tropis.points.admin.v1.PointsAdminService: the points of the people of the
 * caller's own tenant (policy/authz.rego, resource `points`).
 */
@RpcService(PointsAdminService)
export class PointsAdminRpcController implements ServiceImpl<
  typeof PointsAdminService
> {
  constructor(
    private readonly ledger: PointsLedgerService,
    private readonly authz: RpcAuthzService,
  ) {}

  @Authorize(POINTS_RESOURCE, 'read')
  async getPointsAccount(
    req: GetPointsAccountRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof PointsAccountSchema>> {
    const { tenantId } = this.authz.caller(ctx);
    const at = req.at && timestampDate(req.at);
    const account = await this.ledger.account(tenantId, req.userId, at);
    return {
      userId: req.userId,
      balance: account.balance,
      entryCount: account.seq,
      lastEntryAt: account.at && timestampFromDate(account.at),
    };
  }

  @Authorize(POINTS_RESOURCE, 'read')
  async listPointsEntries(
    req: ListPointsEntriesRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof ListPointsEntriesResponseSchema>> {
    const { tenantId } = this.authz.caller(ctx);
    // The number the page ends before; 0 is the first page.
    const before = decodeOffsetPageToken(req.pageToken);
    if (before === undefined) {
      throw AppError.validation([
        { field: 'page_token', description: 'page_token is not valid' },
      ]);
    }
    const page = await this.ledger.entries(
      tenantId,
      req.userId,
      resolvePageSize(req.pageSize),
      before || undefined,
    );
    return {
      entries: page.entries.map(toMessage),
      nextPageToken: page.before ? encodeOffsetPageToken(page.before) : '',
    };
  }

  @Authorize(POINTS_RESOURCE, 'write')
  @Audited('points.grant', { target: 'userId' })
  async grantPoints(
    req: GrantPointsRequest,
    ctx: HandlerContext,
  ): Promise<EntryShape> {
    return toMessage(
      await this.ledger.grant(
        this.command(req, ctx),
        req.points,
        req.reason as PointsReason,
      ),
    );
  }

  @Authorize(POINTS_RESOURCE, 'write')
  @Audited('points.spend', { target: 'userId' })
  async spendPoints(
    req: SpendPointsRequest,
    ctx: HandlerContext,
  ): Promise<EntryShape> {
    return toMessage(
      await this.ledger.spend(
        this.command(req, ctx),
        req.points,
        req.reason as PointsReason,
      ),
    );
  }

  @Authorize(POINTS_RESOURCE, 'write')
  @Audited('points.reverse', { target: 'userId' })
  async reversePointsEntry(
    req: ReversePointsEntryRequest,
    ctx: HandlerContext,
  ): Promise<EntryShape> {
    return toMessage(
      await this.ledger.reverse(this.command(req, ctx), req.number),
    );
  }

  private command(
    req: { userId: string; note: string; idempotencyKey: string },
    ctx: HandlerContext,
  ): IPointsCommand {
    const { tenantId, sub } = this.authz.caller(ctx);
    return {
      tenantId,
      userId: req.userId,
      actorId: sub,
      note: req.note.trim(),
      idempotencyKey: req.idempotencyKey,
    };
  }
}
