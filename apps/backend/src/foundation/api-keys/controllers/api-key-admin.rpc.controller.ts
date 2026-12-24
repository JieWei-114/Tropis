import type { MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { Audited } from '../../../common/audit/audited.decorator';
import {
  ApiKeyAdminService,
  type ApiKeySchema as ApiKeyMessage,
  type CreateApiKeyRequest,
  type IssuedApiKeySchema,
  type ListApiKeysRequest,
  type ListApiKeysResponseSchema,
  type RevokeApiKeyRequest,
  type RotateApiKeyRequest,
} from '../../../gen/apikey/admin/v1/api_key_admin_pb';
import type { ApiKeyScope } from '../../../kernel/auth/api-key-directory.port';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import { RpcValidate } from '../../../transport/rpc/rpc-validate.decorator';
import { API_KEY_RESOURCE } from '../constants/api-key.constants';
import {
  CreateApiKeyRpcDto,
  RevokeApiKeyRpcDto,
  RotateApiKeyRpcDto,
} from '../dto/api-key-rpc.dto';
import type { IApiKey, IIssuedApiKey } from '../interfaces/api-key.interface';
import { ApiKeyService } from '../services/api-key.service';

type ApiKeyShape = MessageInitShape<typeof ApiKeyMessage>;
type IssuedShape = MessageInitShape<typeof IssuedApiKeySchema>;

const timestamp = (date?: Date) => (date ? timestampFromDate(date) : undefined);

function toMessage(key: IApiKey): ApiKeyShape {
  return {
    id: key.id,
    name: key.name,
    scopes: key.scopes,
    status: key.status,
    requestsPerMinute: key.requestsPerMinute ?? 0,
    createdBy: key.createdBy,
    createdAt: timestamp(key.createdAt),
    expiresAt: timestamp(key.expiresAt),
    revokedAt: timestamp(key.revokedAt),
    lastUsedAt: timestamp(key.lastUsedAt),
    replacedBy: key.replacedBy ?? '',
  };
}

const toIssued = ({ key, secret }: IIssuedApiKey): IssuedShape => ({
  key: toMessage(key),
  secret,
});

/**
 * tropis.apikey.admin.v1.ApiKeyAdminService: the keys of the caller's own
 * tenant, for its admins (policy/authz.rego, resource `api_key`).
 */
@RpcService(ApiKeyAdminService)
export class ApiKeyAdminRpcController implements ServiceImpl<
  typeof ApiKeyAdminService
> {
  constructor(
    private readonly keys: ApiKeyService,
    private readonly authz: RpcAuthzService,
  ) {}

  @Authorize(API_KEY_RESOURCE, 'list')
  async listApiKeys(
    _req: ListApiKeysRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof ListApiKeysResponseSchema>> {
    const { tenantId } = this.authz.caller(ctx);
    return { keys: (await this.keys.list(tenantId)).map(toMessage) };
  }

  @Authorize(API_KEY_RESOURCE, 'create')
  @Audited('api_key.create')
  @RpcValidate(CreateApiKeyRpcDto)
  async createApiKey(
    req: CreateApiKeyRequest,
    ctx: HandlerContext,
  ): Promise<IssuedShape> {
    const { tenantId, sub } = this.authz.caller(ctx);
    const input = {
      name: req.name,
      scopes: req.scopes as ApiKeyScope[],
      expiresInDays: req.expiresInDays || undefined,
      requestsPerMinute: req.requestsPerMinute || undefined,
    };
    return toIssued(await this.keys.create(tenantId, input, sub));
  }

  @Authorize(API_KEY_RESOURCE, 'rotate')
  @Audited('api_key.rotate')
  @RpcValidate(RotateApiKeyRpcDto)
  async rotateApiKey(
    req: RotateApiKeyRequest,
    ctx: HandlerContext,
  ): Promise<IssuedShape> {
    const { tenantId, sub } = this.authz.caller(ctx);
    return toIssued(
      await this.keys.rotate(tenantId, req.id, req.overlapHours, sub),
    );
  }

  @Authorize(API_KEY_RESOURCE, 'revoke')
  @Audited('api_key.revoke')
  @RpcValidate(RevokeApiKeyRpcDto)
  async revokeApiKey(
    req: RevokeApiKeyRequest,
    ctx: HandlerContext,
  ): Promise<ApiKeyShape> {
    const { tenantId, sub } = this.authz.caller(ctx);
    return toMessage(await this.keys.revoke(tenantId, req.id, sub));
  }
}
