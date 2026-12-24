import type { MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import {
  decodePageToken,
  encodeKeysetPageToken,
} from '../../../kernel/pagination';
import { Audited } from '../../../common/audit/audited.decorator';
import {
  UserAdminService,
  type CreateUserRequest,
  type DeleteUserRequest,
  type PurgeUserRequest,
  type GetUserRequest,
  type ListOnboardingRequest,
  type ListOnboardingResponseSchema,
  type ListSimilarUsersRequest,
  type ListUsersRequest,
  type ListUsersResponseSchema,
  type OnboardingRunSchema,
  type SearchUsersRequest,
  type SearchUsersResponseSchema,
  type SetUserRolesRequest,
  type UpdateUserRequest,
  type UserSchema,
  type WatchOnboardingRequest,
} from '../../../gen/user/admin/v1/user_admin_pb';
import { AppError } from '../../../kernel/errors';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import {
  RpcAuthzService,
  rpcClientAddress,
} from '../../../transport/rpc/rpc-authz.service';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import { RpcValidate } from '../../../transport/rpc/rpc-validate.decorator';
import {
  OnboardingService,
  type OnboardingItem,
} from '../../onboarding/services/onboarding.service';
import { UserSearchService } from '../../user-directory/services/user-search.service';
import { USER_RESOURCE } from '../constants/user.constants';
import { UserRole } from '../constants/user.enums';
import {
  ListSimilarUsersRpcDto,
  ListUsersRpcDto,
  SearchUsersRpcDto,
  SetUserRolesRpcDto,
  WatchOnboardingRpcDto,
} from '../dto/user-admin-rpc.dto';
import {
  CreateUserRpcDto,
  FindByIdRpcDto,
  UpdateUserRpcDto,
} from '../dto/user-rpc.dto';
import type { IUserResponse } from '../interfaces/user.interface';
import { UserService } from '../services/user.service';
import { patchFromMask } from '../transformers/user-patch';

type User = MessageInitShape<typeof UserSchema>;

const timestamp = (iso?: string | null) =>
  iso ? timestampFromDate(new Date(iso)) : undefined;

const toRun = (
  run: OnboardingItem,
): MessageInitShape<typeof OnboardingRunSchema> => ({
  workflowId: run.workflowId,
  userId: run.userId,
  status: run.status,
  startTime: timestamp(run.startTime),
  closeTime: timestamp(run.closeTime),
});

function toMessage(u: IUserResponse): User {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    age: u.age ?? 0,
    status: u.status,
    loginCount: u.loginCount,
    roles: u.roles,
    createTime: timestamp(u.createdAt),
    updateTime: timestamp(u.updatedAt),
  };
}

/**
 * tropis.user.admin.v1.UserAdminService: the users of the caller's own tenant,
 * for its admins (policy/authz.rego, resource `user`).
 */
@RpcService(UserAdminService)
export class UserAdminRpcController implements ServiceImpl<
  typeof UserAdminService
> {
  constructor(
    private readonly users: UserService,
    private readonly directory: UserSearchService,
    private readonly onboarding: OnboardingService,
    private readonly authz: RpcAuthzService,
  ) {}

  @Authorize(USER_RESOURCE, 'list')
  @RpcValidate(ListUsersRpcDto)
  async listUsers(
    req: ListUsersRequest,
  ): Promise<MessageInitShape<typeof ListUsersResponseSchema>> {
    // Keyset pages behind the opaque token: a deep page costs what the first
    // does, and changing page_size between calls neither repeats nor skips
    // rows.
    const token = decodePageToken(req.pageToken);
    if (!token || ('offset' in token && token.offset > 0)) {
      throw AppError.validation([
        { field: 'page_token', description: 'page_token is not valid' },
      ]);
    }
    const page = await this.users.findPage(
      RpcAuthzService.clampLimit(req.pageSize, 20, 100),
      'keyset' in token ? token.keyset : undefined,
    );
    return {
      users: page.data.map(toMessage),
      nextPageToken: page.next ? encodeKeysetPageToken(page.next) : '',
      totalSize: page.total,
    };
  }

  @Authorize(USER_RESOURCE, 'read')
  @RpcValidate(FindByIdRpcDto)
  async getUser(req: GetUserRequest): Promise<User> {
    return toMessage(await this.users.findById(req.id));
  }

  @Authorize(USER_RESOURCE, 'list')
  @RpcValidate(SearchUsersRpcDto)
  async searchUsers(
    req: SearchUsersRequest,
  ): Promise<MessageInitShape<typeof SearchUsersResponseSchema>> {
    const users = await this.directory.search(
      req.query,
      RpcAuthzService.clampLimit(req.pageSize, 10, 50),
    );
    return { users: users.map(toMessage) };
  }

  @Authorize(USER_RESOURCE, 'list')
  @RpcValidate(ListSimilarUsersRpcDto)
  async listSimilarUsers(
    req: ListSimilarUsersRequest,
  ): Promise<{ users: User[] }> {
    const users = await this.directory.findSimilar(
      req.userId,
      RpcAuthzService.clampLimit(req.pageSize, 5, 50),
    );
    return { users: users.map(toMessage) };
  }

  @Authorize(USER_RESOURCE, 'create')
  @Audited('user.create')
  @RpcValidate(CreateUserRpcDto)
  async createUser(req: CreateUserRequest, ctx: HandlerContext): Promise<User> {
    const user = await this.users.create(
      {
        name: req.name,
        email: req.email,
        password: req.password,
        age: req.age || undefined,
        idempotencyKey: req.idempotencyKey || undefined,
      },
      `user:${this.authz.caller(ctx).sub}`,
    );
    return toMessage(user);
  }

  @Authorize(USER_RESOURCE, 'update')
  @Audited('user.update')
  @RpcValidate(UpdateUserRpcDto)
  async updateUser(req: UpdateUserRequest, ctx: HandlerContext): Promise<User> {
    if (!req.updateMask?.paths.length) {
      throw AppError.validation([
        { field: 'update_mask', description: 'update_mask is required' },
      ]);
    }
    const patch = patchFromMask(req);
    await this.assertManageable(ctx, req.id);
    return toMessage(
      await this.users.update(req.id, patch, {
        userId: this.authz.caller(ctx).sub,
        currentPassword: req.currentPassword || undefined,
        ip: rpcClientAddress(ctx),
      }),
    );
  }

  @Authorize(USER_RESOURCE, 'delete')
  @Audited('user.delete')
  @RpcValidate(FindByIdRpcDto)
  async deleteUser(
    req: DeleteUserRequest,
    ctx: HandlerContext,
  ): Promise<Record<string, never>> {
    await this.assertManageable(ctx, req.id);
    await this.users.delete(req.id);
    return {};
  }

  @Authorize(USER_RESOURCE, 'purge')
  @Audited('user.purge')
  @RpcValidate(FindByIdRpcDto)
  async purgeUser(req: PurgeUserRequest): Promise<Record<string, never>> {
    await this.users.erase(req.id);
    return {};
  }

  @Authorize(USER_RESOURCE, 'manage_roles')
  @Audited('user.manage_roles')
  @RpcValidate(SetUserRolesRpcDto)
  async setUserRoles(
    req: SetUserRolesRequest,
    ctx: HandlerContext,
  ): Promise<User> {
    await this.assertManageable(ctx, req.id);
    await this.users.updateRoles(req.id, req.roles as UserRole[]);
    return toMessage(await this.users.findById(req.id));
  }

  @Authorize(USER_RESOURCE, 'list')
  async listOnboarding(
    _req: ListOnboardingRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof ListOnboardingResponseSchema>> {
    const { available, summary, items } = await this.onboarding.summary(
      this.authz.caller(ctx).tenantId,
    );
    return {
      available,
      ...summary,
      runs: items.map(toRun),
    };
  }

  /**
   * A server stream: progress is worth a message each time it changes, and
   * the call ends by itself when the run does. The admission interceptor
   * bounds how many are open and for how long; the client opens it again.
   */
  @Authorize(USER_RESOURCE, 'list')
  @RpcValidate(WatchOnboardingRpcDto)
  async *watchOnboarding(
    req: WatchOnboardingRequest,
    ctx: HandlerContext,
  ): AsyncGenerator<MessageInitShape<typeof OnboardingRunSchema>> {
    const { tenantId } = this.authz.caller(ctx);
    let found = false;
    for await (const run of this.onboarding.watch(
      tenantId,
      req.userId,
      ctx.signal,
    )) {
      found = true;
      yield toRun(run);
    }
    if (!found && !ctx.signal.aborted) throw new AppError('NOT_FOUND');
  }

  /**
   * An operator's account belongs to a tenant but reaches past it: an admin
   * who could reset its password would become one. Changing it needs a
   * permission of its own, which the policy gives nobody here; the operator
   * changes their own account on the public tier.
   */
  private async assertManageable(
    ctx: HandlerContext,
    id: string,
  ): Promise<void> {
    const { tenantId, ...caller } = this.authz.caller(ctx);
    const target = await this.users.findMember(tenantId, id);
    if (!target?.roles.includes(UserRole.OPERATOR)) return;
    await this.authz.assert(
      { tenantId, ...caller },
      USER_RESOURCE,
      'manage_operator',
    );
  }
}
