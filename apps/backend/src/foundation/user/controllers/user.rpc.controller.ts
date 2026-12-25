import type { MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { AuditLogService } from '../../../common/audit/audit-log.service';
import { AUDIT_OUTCOME } from '../../../common/audit/audit.constants';
import { describeAudit } from '../../../common/audit/audit-details';
import { Audited } from '../../../common/audit/audited.decorator';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { getRequestId } from '../../../transport/http/middleware/correlation-id.middleware';
import { Public } from '../../../transport/http/decorators/public.decorator';
import { hashEmail } from '../../../kernel/observability/redaction';
import { ACCOUNT_RESOURCE } from '../constants/user.constants';
import type { UserStatus } from '../constants/user.enums';
import { ReplaceUserDto } from '../dto/replace-user.dto';
import type { IUserResponse } from '../interfaces/user.interface';
import { UserService } from '../services/user.service';
import { patchFromMask, patchFromSetFields } from '../transformers/user-patch';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import { RequireHumanCheck } from '../../../transport/rpc/require-human-check.decorator';
import {
  RpcAuthzService,
  rpcClientAddress,
  type RpcCaller,
} from '../../../transport/rpc/rpc-authz.service';
import {
  UserService as UserServiceDesc,
  type EmptyRequest,
  type FindByIdRequest,
  type RecordTrackingConsentRequest,
  type ReplaceUserRequest,
  type SignUpRequest,
  type UpdateUserRequest,
  type UserResponseSchema,
} from '../../../gen/user/v1/user_pb';

type UserResponse = MessageInitShape<typeof UserResponseSchema>;

const timestamp = (iso?: string) =>
  iso ? timestampFromDate(new Date(iso)) : undefined;

function toRpcUser(u: IUserResponse): UserResponse {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    age: u.age ?? 0,
    status: u.status,
    loginCount: u.loginCount,
    roles: u.roles,
    createdAt: timestamp(u.createdAt),
    updatedAt: timestamp(u.updatedAt),
  };
}

/** The methods in the contract that are no longer served (deprecated there). */
type Retired = 'create' | 'findAll' | 'delete' | 'search' | 'findSimilar';

/**
 * Implements tropis.user.v1.UserService (proto/user/v1/user.proto): the
 * caller's own account. SignUp needs no token; every other method acts on the
 * account of the token's user and no other, which the policy checks from the
 * request's `id` before the handler runs. Everyone else's records are
 * UserAdminRpcController, on the admin listener.
 *
 * Try it (from the repo root, with the backend running):
 *   grpcurl -plaintext -H 'x-tenant-id: dev' \
 *     -d '{"name":"Alice","email":"alice@example.com","password":"password123"}' \
 *     localhost:50051 tropis.user.v1.UserService/SignUp
 */
@RpcService(UserServiceDesc)
export class UserRpcController implements Omit<
  ServiceImpl<typeof UserServiceDesc>,
  Retired
> {
  constructor(
    private readonly userService: UserService,
    private readonly authz: RpcAuthzService,
    private readonly auditLog: AuditLogService,
  ) {}

  // Its own per-IP and per-tenant limits apply (SignupPolicyService).
  @Public()
  @RequireHumanCheck('sign_up')
  @Audited('user.sign_up')
  async signUp(req: SignUpRequest, ctx: HandlerContext): Promise<UserResponse> {
    // Nobody is signed in: until there is an account, the entry has its hash.
    describeAudit({ target: hashEmail(req.email) });
    const user = await this.userService.signUp(
      {
        name: req.name,
        email: req.email,
        password: req.password,
        age: req.age || undefined,
        idempotencyKey: req.idempotencyKey || undefined,
      },
      rpcClientAddress(ctx),
    );
    describeAudit({ actorUserId: user.id, target: user.id });
    return toRpcUser(user);
  }

  @Authorize(ACCOUNT_RESOURCE, 'read', { field: 'id' })
  async findById(req: FindByIdRequest): Promise<UserResponse> {
    return toRpcUser(await this.userService.findById(req.id));
  }

  @Authorize(ACCOUNT_RESOURCE, 'read', 'caller')
  async getMe(_req: EmptyRequest, ctx: HandlerContext): Promise<UserResponse> {
    const caller = this.authz.caller(ctx);
    return toRpcUser(await this.userService.findById(caller.sub));
  }

  @Audited('user.update', { target: 'id' })
  @Authorize(ACCOUNT_RESOURCE, 'update', { field: 'id' })
  async update(
    req: UpdateUserRequest,
    ctx: HandlerContext,
  ): Promise<UserResponse> {
    const caller = this.authz.caller(ctx);
    const dto = req.updateMask?.paths.length
      ? patchFromMask(req)
      : patchFromSetFields(req);
    if (dto.status !== undefined) await this.assertMaySetStatus(caller);
    return toRpcUser(
      await this.userService.update(req.id, dto, {
        userId: caller.sub,
        currentPassword: req.currentPassword || undefined,
        ip: rpcClientAddress(ctx),
      }),
    );
  }

  @Audited('user.replace', { target: 'id' })
  @Authorize(ACCOUNT_RESOURCE, 'update', { field: 'id' })
  async replace(
    req: ReplaceUserRequest,
    ctx: HandlerContext,
  ): Promise<UserResponse> {
    // ReplaceUserRpcDto requires a known status: proto3 sends an omitted
    // string as '', which would drop the user out of every status filter.
    const caller = this.authz.caller(ctx);
    const dto = new ReplaceUserDto();
    dto.name = req.name;
    dto.email = req.email;
    // Replace always carries a status, so restating the current one is fine.
    const current = await this.userService.findById(req.id);
    if ((req.status as UserStatus) !== current.status) {
      await this.assertMaySetStatus(caller);
    }
    dto.status = req.status as UserStatus;
    if (req.password) dto.password = req.password;
    dto.age = req.age; // 0 clears it: this replaces the whole user
    return toRpcUser(
      await this.userService.update(req.id, dto, {
        userId: caller.sub,
        currentPassword: req.currentPassword || undefined,
        ip: rpcClientAddress(ctx),
      }),
    );
  }

  /**
   * Written here rather than with @Audited: that names the method, and this
   * entry has to say what was answered.
   */
  @Authorize(ACCOUNT_RESOURCE, 'update', 'caller')
  // eslint-disable-next-line @typescript-eslint/require-await -- the contract is async
  async recordTrackingConsent(
    req: RecordTrackingConsentRequest,
    ctx: HandlerContext,
  ): Promise<Record<string, never>> {
    const caller = this.authz.caller(ctx);
    this.auditLog.record({
      action: `privacy.tracking_${req.choice}`,
      actorUserId: caller.sub,
      tenantId: caller.tenantId,
      resource: `privacy-notice/${req.notice}`,
      transport: 'rpc',
      outcome: AUDIT_OUTCOME.SUCCESS,
      traceId: getRequestId(),
      timestamp: new Date(),
    });
    return {};
  }

  /**
   * status is an access-control field (an inactive user cannot sign in), so
   * writing it takes more than `update`; otherwise anyone could lift their
   * own suspension.
   */
  private assertMaySetStatus(caller: RpcCaller): Promise<void> {
    return this.authz.assert(
      caller,
      ACCOUNT_RESOURCE,
      'set_status',
      caller.sub,
    );
  }
}
