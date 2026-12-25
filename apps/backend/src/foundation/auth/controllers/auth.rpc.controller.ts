import type { MessageInitShape } from '@bufbuild/protobuf';
import { Inject } from '@nestjs/common';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { Throttle } from '@nestjs/throttler';
import { describeAudit } from '../../../common/audit/audit-details';
import { Audited } from '../../../common/audit/audited.decorator';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { Public } from '../../../transport/http/decorators/public.decorator';
import {
  FLAGS,
  shownFeaturesOff,
  type FlagsPort,
} from '../../../infrastructure/flags/flags.port';
import { ACCOUNT_RESOURCE } from '../../user/constants/user.constants';
import { hashEmail } from '../../../kernel/observability/redaction';
import { TenantContext } from '../../../kernel/tenant/tenant.context';
import { AuthService as AuthDomainService } from '../services/auth.service';
import { AppError } from '../../../kernel/errors';
import { LoginLockoutService } from '../services/login-lockout.service';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import {
  RpcAuthzService,
  rpcClientAddress,
} from '../../../transport/rpc/rpc-authz.service';
import {
  AuthService,
  type CurrentUserResponseSchema,
  type EmptyRequest,
  type LoginRequest,
  type LoginResponseSchema,
} from '../../../gen/auth/v1/auth_pb';

/**
 * Implements tropis.auth.v1.AuthService (proto/auth/v1/auth.proto).
 *
 * Login runs the same credential check as the REST login (lockout, password,
 * account status) in the tenant named by X-Tenant-ID, plus a
 * per-email attempt limit, and returns an access token only; the refresh
 * token comes from the REST login.
 */
@RpcService(AuthService)
export class AuthRpcController implements ServiceImpl<typeof AuthService> {
  constructor(
    private readonly auth: AuthDomainService,
    private readonly lockout: LoginLockoutService,
    private readonly authz: RpcAuthzService,
    private readonly tenantCtx: TenantContext,
    @Inject(FLAGS) private readonly flags: FlagsPort,
  ) {}

  @Public()
  @Throttle({ auth: {} }) // RATE_LIMIT_AUTH per RATE_LIMIT_TTL_MS, as REST login
  @Audited('auth.login')
  async login(
    req: LoginRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof LoginResponseSchema>> {
    const tenantId = this.tenantCtx.tenant;
    if (!req.email || !req.password) {
      throw new AppError('AUTH_INVALID_CREDENTIALS');
    }
    describeAudit({ target: hashEmail(req.email) });
    await this.lockout.assertRpcLoginAllowed(tenantId, req.email);
    const accessToken = await this.auth.loginAccessOnly(
      tenantId,
      { email: req.email, password: req.password },
      rpcClientAddress(ctx),
    );
    return { accessToken };
  }

  @Authorize(ACCOUNT_RESOURCE, 'read', 'caller')
  async getCurrentUser(
    _req: EmptyRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof CurrentUserResponseSchema>> {
    const caller = this.authz.caller(ctx);
    return {
      userId: caller.sub,
      email: caller.email,
      roles: [...caller.roles],
      permissions: await this.authz.permissions(caller),
      featuresOff: await shownFeaturesOff(this.flags, this.tenantCtx.tenant),
    };
  }
}
