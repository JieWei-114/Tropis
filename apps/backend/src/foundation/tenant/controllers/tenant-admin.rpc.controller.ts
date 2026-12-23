import type { MessageInitShape } from '@bufbuild/protobuf';
import type { ServiceImpl } from '@connectrpc/connect';
import { Inject } from '@nestjs/common';
import {
  decodeOffsetPageToken,
  encodeOffsetPageToken,
  resolvePageSize,
} from '../../../kernel/pagination';
import { Audited } from '../../../common/audit/audited.decorator';
import {
  TenantAdminService,
  type CreateTenantRequest,
  type ListTenantsRequest,
  type ListTenantsResponseSchema,
  type TenantSchema,
  type UpdateTenantRequest,
} from '../../../gen/tenant/admin/v1/tenant_admin_pb';
import { AppError } from '../../../kernel/errors';
import { parseTenantId } from '../../../kernel/tenant/tenant.context';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
  type TenantRecord,
  type TenantStatus,
} from '../../../kernel/tenant/tenant-directory.port';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import { RpcValidate } from '../../../transport/rpc/rpc-validate.decorator';
import { TENANT_RESOURCE } from '../constants/tenant.constants';
import {
  CreateTenantRpcDto,
  ListTenantsRpcDto,
  UpdateTenantRpcDto,
} from '../dto/tenant-admin-rpc.dto';

type Tenant = MessageInitShape<typeof TenantSchema>;

const toMessage = (t: TenantRecord): Tenant => ({
  id: t.id,
  name: t.name,
  status: t.status,
  selfSignup: t.selfSignup,
});

/**
 * tropis.tenant.admin.v1.TenantAdminService: the registry of every tenant, for
 * platform operators only (policy/authz.rego, resource `tenant`).
 */
@RpcService(TenantAdminService)
export class TenantAdminRpcController implements ServiceImpl<
  typeof TenantAdminService
> {
  constructor(
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
  ) {}

  @Authorize(TENANT_RESOURCE, 'list')
  @RpcValidate(ListTenantsRpcDto)
  async listTenants(
    req: ListTenantsRequest,
  ): Promise<MessageInitShape<typeof ListTenantsResponseSchema>> {
    const offset = decodeOffsetPageToken(req.pageToken);
    if (offset === undefined) {
      throw AppError.validation([
        { field: 'page_token', description: 'page_token is not valid' },
      ]);
    }
    const limit = resolvePageSize(req.pageSize);
    // One past the page says whether there is another.
    const rows = await this.tenants.list(offset, limit + 1);
    return {
      tenants: rows.slice(0, limit).map(toMessage),
      nextPageToken:
        rows.length > limit ? encodeOffsetPageToken(offset + limit) : '',
    };
  }

  @Authorize(TENANT_RESOURCE, 'create')
  @Audited('tenant.create')
  @RpcValidate(CreateTenantRpcDto)
  async createTenant(req: CreateTenantRequest): Promise<Tenant> {
    return toMessage(
      await this.tenants.create({
        id: parseTenantId(req.id),
        name: req.name,
        selfSignup: req.selfSignup,
      }),
    );
  }

  @Authorize(TENANT_RESOURCE, 'update')
  @Audited('tenant.update')
  @RpcValidate(UpdateTenantRpcDto)
  async updateTenant(req: UpdateTenantRequest): Promise<Tenant> {
    return toMessage(
      await this.tenants.update(parseTenantId(req.id), patchFrom(req)),
    );
  }
}

/** Exactly the fields update_mask lists (AIP-134). */
function patchFrom(
  req: UpdateTenantRequest,
): Partial<Omit<TenantRecord, 'id'>> {
  const patch: Partial<Omit<TenantRecord, 'id'>> = {};
  const violations: { field: string; description: string }[] = [];
  const paths = new Set(req.updateMask?.paths);
  if (paths.size === 0) {
    violations.push({
      field: 'update_mask',
      description: 'update_mask is required',
    });
  }
  for (const path of paths) {
    if (path === 'self_signup') patch.selfSignup = req.selfSignup;
    else if (path === 'name' && req.name) patch.name = req.name;
    else if (path === 'status' && req.status) {
      patch.status = req.status as TenantStatus;
    } else {
      const known = path === 'name' || path === 'status';
      violations.push({
        field: known ? path : 'update_mask',
        description: known
          ? `${path} cannot be cleared`
          : `${path} is not an updatable field`,
      });
    }
  }
  if (violations.length > 0) throw AppError.validation(violations);
  return patch;
}
