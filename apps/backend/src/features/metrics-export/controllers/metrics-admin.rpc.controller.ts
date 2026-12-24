import type { MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { Audited } from '../../../common/audit/audited.decorator';
import {
  MetricsAdminService,
  type CreateMetricsExportRequest,
  type GetMetricsExportRequest,
  type MetricsExportSchema,
} from '../../../gen/metrics/admin/v1/metrics_admin_pb';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import type { ExportMetric } from '../constants/metrics-export.constants';
import type { IMetricsExport } from '../interfaces/metrics-export.interface';
import { MetricsExportsService } from '../services/metrics-exports.service';

type ExportShape = MessageInitShape<typeof MetricsExportSchema>;

const toMessage = (made: IMetricsExport, downloadUrl = ''): ExportShape => ({
  id: made.id,
  metric: made.metric,
  firstDay: made.firstDay,
  lastDay: made.lastDay,
  status: made.status,
  rowCount: made.rowCount ?? 0,
  downloadUrl,
  createdBy: made.createdBy,
  createTime: timestampFromDate(made.createdAt),
  finishTime: made.finishedAt && timestampFromDate(made.finishedAt),
  expireTime: timestampFromDate(made.expireAt),
});

/**
 * tropis.metrics.admin.v1.MetricsAdminService: the product metrics of the
 * caller's own tenant as a file.
 */
@RpcService(MetricsAdminService)
export class MetricsAdminRpcController implements ServiceImpl<
  typeof MetricsAdminService
> {
  constructor(
    private readonly exports: MetricsExportsService,
    private readonly authz: RpcAuthzService,
  ) {}

  @Authorize('analytics', 'export')
  @Audited('metrics.export')
  async createMetricsExport(
    req: CreateMetricsExportRequest,
    ctx: HandlerContext,
  ): Promise<ExportShape> {
    const { tenantId, sub } = this.authz.caller(ctx);
    return toMessage(
      await this.exports.create({
        tenantId,
        actorId: sub,
        metric: req.metric as ExportMetric,
        firstDay: req.firstDay,
        lastDay: req.lastDay,
        idempotencyKey: req.idempotencyKey,
      }),
    );
  }

  @Authorize('analytics', 'export')
  async getMetricsExport(
    req: GetMetricsExportRequest,
    ctx: HandlerContext,
  ): Promise<ExportShape> {
    const { tenantId } = this.authz.caller(ctx);
    const found = await this.exports.get(tenantId, req.id);
    return toMessage(found.export, found.downloadUrl);
  }
}
