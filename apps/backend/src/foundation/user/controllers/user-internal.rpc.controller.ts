import type { MessageInitShape } from '@bufbuild/protobuf';
import type { ServiceImpl } from '@connectrpc/connect';
import { Audited } from '../../../common/audit/audited.decorator';
import { AppError } from '../../../kernel/errors';
import { UserService } from '../services/user.service';
import { TenantContext } from '../../../kernel/tenant/tenant.context';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import { RpcValidate } from '../../../transport/rpc/rpc-validate.decorator';
import { GetUserByEmailRpcDto } from '../dto/user-rpc.dto';
import {
  UserInternalService,
  type GetUserByEmailRequest,
  type InternalUserResponseSchema,
} from '../../../gen/user/internal/v1/user_internal_pb';

/**
 * Internal-tier handler: tropis.user.internal.v1.UserInternalService
 * (proto/user/internal/v1/user_internal.proto, docs/api-conventions.md).
 *
 * Served only on the internal listener (RPC_INTERNAL_PORT), which is
 * ClusterIP-only and NetworkPolicy-restricted. Zero-trust all the same: the
 * internal tier's service identity (`x-service-token`, and the methods and
 * tenants its caller is held to: service-identity.interceptor.ts) is checked
 * before validation and before this handler runs.
 */
@RpcService(UserInternalService)
export class UserInternalRpcController implements ServiceImpl<
  typeof UserInternalService
> {
  constructor(
    private readonly userService: UserService,
    private readonly tenantCtx: TenantContext,
  ) {}

  // A person's data leaves for another service: the audit trail says which.
  @Audited('user.internal-lookup')
  @RpcValidate(GetUserByEmailRpcDto)
  async getUserByEmail(
    req: GetUserByEmailRequest,
  ): Promise<MessageInitShape<typeof InternalUserResponseSchema>> {
    if (!req.email) {
      throw AppError.validation([
        { field: 'email', description: 'email is required' },
      ]);
    }

    const user = await this.userService.findAccountByEmail(
      this.tenantCtx.tenant,
      req.email,
    );
    if (!user) {
      throw new AppError('USER_NOT_FOUND');
    }

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      age: user.age ?? 0,
      status: user.status,
      loginCount: user.loginCount,
    };
  }
}
