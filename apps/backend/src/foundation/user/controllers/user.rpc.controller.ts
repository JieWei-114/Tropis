import type { MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { decodePageToken, encodeKeysetPageToken } from '@tropis/shared';
import { Audited } from '../../../common/audit/audited.decorator';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { Public } from '../../../transport/http/decorators/public.decorator';
import { AppError } from '../../../kernel/errors';
import { USER_RESOURCE } from '../constants/user.constants';
import { UserSearchService } from '../../user-directory/services/user-search.service';
import { UserService } from '../services/user.service';
import { IUserResponse } from '../interfaces/user.interface';
import { UserRole, UserStatus } from '../constants/user.enums';
import { UpdateUserDto } from '../dto/update-user.dto';
import { ReplaceUserDto } from '../dto/replace-user.dto';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import { RpcValidate } from '../../../transport/rpc/rpc-validate.decorator';
import {
  CreateUserRpcDto,
  DeleteUserRpcDto,
  FindAllRpcDto,
  FindByIdRpcDto,
  FindSimilarRpcDto,
  ReplaceUserRpcDto,
  SearchUsersRpcDto,
  UpdateUserRpcDto,
} from '../dto/user-rpc.dto';
import {
  RpcAuthzService,
  rpcClientAddress,
  type RpcCaller,
} from '../../../transport/rpc/rpc-authz.service';
import {
  UserService as UserServiceDesc,
  type CreateUserRequest,
  type DeleteUserRequest,
  type EmptyRequest,
  type FindAllRequest,
  type FindByIdRequest,
  type FindSimilarRequest,
  type ReplaceUserRequest,
  type SearchUsersRequest,
  type UpdateUserRequest,
  type UserResponseSchema,
  type UsersResponseSchema,
} from '../../../gen/user/v1/user_pb';

type UserResponse = MessageInitShape<typeof UserResponseSchema>;
type UsersResponse = MessageInitShape<typeof UsersResponseSchema>;

function toRpcUser(u: IUserResponse): UserResponse {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    age: u.age ?? 0,
    status: u.status,
    loginCount: u.loginCount,
    createdAt: u.createdAt
      ? timestampFromDate(new Date(u.createdAt))
      : undefined,
    updatedAt: u.updatedAt
      ? timestampFromDate(new Date(u.updatedAt))
      : undefined,
  };
}

/**
 * Implements tropis.user.v1.UserService (proto/user/v1/user.proto).
 *
 * Every method except Create requires a valid JWT in the `authorization`
 * header and the `user` permission its @Authorize names; methods that act on
 * one record also require owner-or-admin. Create is self sign-up without a token (gated by the
 * tenant's self sign-up flag and rate limits), and an admin create with one.
 *
 * Try it (from the repo root, with the backend running):
 *   grpcurl -plaintext \
 *     -d '{"name":"Alice","email":"alice@example.com","password":"password123"}' \
 *     localhost:50051 tropis.user.v1.UserService/Create
 */
@RpcService(UserServiceDesc)
export class UserRpcController implements ServiceImpl<typeof UserServiceDesc> {
  constructor(
    private readonly userService: UserService,
    private readonly userSearch: UserSearchService,
    private readonly authz: RpcAuthzService,
  ) {}

  /**
   * Record ownership on top of the role permission @Authorize checked.
   *
   * The policy answers "may this role perform this action?", never "on whose
   * record?". `editor` holds `update`, so a role-only check would let any
   * signed-in user modify anyone, including resetting an admin's password.
   */
  private assertCanActOn(ctx: HandlerContext, targetUserId: string): RpcCaller {
    const caller = this.authz.caller(ctx);
    if (!caller.roles.includes(UserRole.ADMIN) && caller.sub !== targetUserId) {
      throw new AppError('FORBIDDEN', {
        detail: 'You may only modify your own account',
      });
    }
    return caller;
  }

  /**
   * The fields an UpdateUser writes. With an update_mask (AIP-134), exactly
   * the listed ones, zero values included, which is the only way to set age
   * to 0; a listed field that cannot be empty (name, email, password, status)
   * but is, and a path that is not updatable, are validation errors. Without
   * one, a field at its proto zero value counts as not set.
   */
  private static patchFrom(req: UpdateUserRequest): UpdateUserDto {
    const dto = new UpdateUserDto();
    const paths = req.updateMask?.paths ?? [];
    if (paths.length === 0) {
      if (req.name) dto.name = req.name;
      if (req.email) dto.email = req.email;
      if (req.password) dto.password = req.password;
      if (req.age) dto.age = req.age;
      if (req.status) dto.status = req.status as UserStatus;
      return dto;
    }
    const violations: { field: string; description: string }[] = [];
    const required = (field: string, value: string) => {
      if (value) return true;
      violations.push({ field, description: `${field} cannot be cleared` });
      return false;
    };
    for (const path of new Set(paths)) {
      switch (path) {
        case 'name':
          if (required(path, req.name)) dto.name = req.name;
          break;
        case 'email':
          if (required(path, req.email)) dto.email = req.email;
          break;
        case 'password':
          if (required(path, req.password)) dto.password = req.password;
          break;
        case 'status':
          if (required(path, req.status)) dto.status = req.status as UserStatus;
          break;
        case 'age':
          dto.age = req.age;
          break;
        default:
          violations.push({
            field: 'update_mask',
            description: `${path} is not an updatable field`,
          });
      }
    }
    if (violations.length > 0) throw AppError.validation(violations);
    return dto;
  }

  private static assertMayWriteStatus(caller: RpcCaller): void {
    if (!caller.roles.includes(UserRole.ADMIN)) {
      throw new AppError('FORBIDDEN', {
        detail: 'Only an admin can change account status',
      });
    }
  }

  /**
   * With a token whose roles hold `user:create`, creates the user in the
   * caller's tenant; otherwise it is self sign-up in the X-Tenant-ID tenant.
   */
  @Public() // self sign-up; its own per-IP and per-tenant limits apply
  @Audited('user.create')
  @RpcValidate(CreateUserRpcDto)
  async create(
    req: CreateUserRequest,
    ctx: HandlerContext,
  ): Promise<UserResponse> {
    const dto = {
      name: req.name,
      email: req.email,
      password: req.password,
      age: req.age || undefined,
      idempotencyKey: req.idempotencyKey || undefined,
    };
    const caller = this.authz.optionalCaller(ctx);
    const user =
      caller && (await this.authz.allows(caller, USER_RESOURCE, 'create'))
        ? await this.userService.create(dto, `user:${caller.sub}`)
        : await this.userService.signUp(dto, rpcClientAddress(ctx));
    return toRpcUser(user);
  }

  // `list`, not `read`: enumeration is admin-only (see infra/opa/authz.rego).
  @Authorize(USER_RESOURCE, 'list')
  @RpcValidate(FindAllRpcDto)
  async findAll(req: FindAllRequest): Promise<UsersResponse> {
    // AIP-158 fields win; page/limit are the deprecated form of the same.
    const aip = req.pageSize > 0 || req.pageToken !== '';
    const limit = RpcAuthzService.clampLimit(
      aip ? req.pageSize : req.limit,
      20,
      100,
    );
    if (!aip) {
      const result = await this.userService.findAll(req.page || 1, limit);
      return offsetPageResponse(
        result.data,
        result.total,
        (result.page - 1) * result.limit,
        limit,
      );
    }
    const token = decodePageToken(req.pageToken);
    if (!token) {
      throw AppError.validation([
        { field: 'page_token', description: 'page_token is not valid' },
      ]);
    }
    // Keyset pages behind the opaque token: a deep page costs what the first
    // does, and changing page_size between calls neither repeats nor skips
    // rows. An offset token a client still holds from before keyset paging
    // is served at its exact offset once; the token it gets back is a
    // keyset one.
    if ('offset' in token && token.offset > 0) {
      const page = await this.userService.findAll(1, limit, token.offset);
      return offsetPageResponse(page.data, page.total, token.offset, limit);
    }
    const position = 'keyset' in token ? token.keyset : undefined;
    const page = await this.userService.findPage(limit, position);
    return {
      users: page.data.map(toRpcUser),
      total: page.total,
      page: Math.floor((position?.served ?? 0) / limit) + 1,
      limit,
      totalPages: Math.ceil(page.total / limit),
      totalSize: page.total,
      nextPageToken: page.next ? encodeKeysetPageToken(page.next) : '',
    };
  }

  // Owner-or-admin: `read` alone would let any signed-in user pull an
  // arbitrary record (including its email) by id.
  @Authorize(USER_RESOURCE, 'read')
  @RpcValidate(FindByIdRpcDto)
  async findById(
    req: FindByIdRequest,
    ctx: HandlerContext,
  ): Promise<UserResponse> {
    this.assertCanActOn(ctx, req.id);
    return toRpcUser(await this.userService.findById(req.id));
  }

  @Authorize(USER_RESOURCE, 'read')
  async getMe(_req: EmptyRequest, ctx: HandlerContext): Promise<UserResponse> {
    const caller = this.authz.caller(ctx);
    return toRpcUser(await this.userService.findById(caller.sub));
  }

  @Audited('user.update')
  @Authorize(USER_RESOURCE, 'update')
  @RpcValidate(UpdateUserRpcDto)
  async update(
    req: UpdateUserRequest,
    ctx: HandlerContext,
  ): Promise<UserResponse> {
    const caller = this.assertCanActOn(ctx, req.id);
    const dto = UserRpcController.patchFrom(req);
    // status is an access-control field (a suspended user cannot log in), so
    // only an admin may write it; otherwise anyone could lift their own
    // suspension by updating themselves back to active.
    if (dto.status !== undefined) {
      UserRpcController.assertMayWriteStatus(caller);
    }
    return toRpcUser(
      await this.userService.update(req.id, dto, {
        userId: caller.sub,
        currentPassword: req.currentPassword || undefined,
        ip: rpcClientAddress(ctx),
      }),
    );
  }

  @Audited('user.replace')
  @Authorize(USER_RESOURCE, 'update')
  @RpcValidate(ReplaceUserRpcDto)
  async replace(
    req: ReplaceUserRequest,
    ctx: HandlerContext,
  ): Promise<UserResponse> {
    // ReplaceUserRpcDto requires a known status: proto3 sends an omitted
    // string as '', which would drop the user out of every status filter.
    const caller = this.assertCanActOn(ctx, req.id);
    const dto = new ReplaceUserDto();
    dto.name = req.name;
    dto.email = req.email;
    // Replace always carries a status, so a non-admin may only restate the one
    // the record already has.
    const current = await this.userService.findById(req.id);
    if ((req.status as UserStatus) !== current.status) {
      UserRpcController.assertMayWriteStatus(caller);
    }
    dto.status = req.status as UserStatus;
    if (req.password) dto.password = req.password;
    if (req.age) dto.age = req.age;
    return toRpcUser(
      await this.userService.update(req.id, dto, {
        userId: caller.sub,
        currentPassword: req.currentPassword || undefined,
        ip: rpcClientAddress(ctx),
      }),
    );
  }

  // Deliberately admin-only (the policy grants `delete` to admin alone): a
  // user cannot delete their own account through this RPC.
  @Audited('user.delete')
  @Authorize(USER_RESOURCE, 'delete')
  @RpcValidate(DeleteUserRpcDto)
  async delete(req: DeleteUserRequest): Promise<{ success: boolean }> {
    await this.userService.delete(req.id);
    return { success: true };
  }

  @Authorize(USER_RESOURCE, 'list')
  @RpcValidate(SearchUsersRpcDto)
  async search(req: SearchUsersRequest): Promise<UsersResponse> {
    const users = await this.userSearch.search(
      req.query,
      RpcAuthzService.clampLimit(req.pageSize || req.size, 10, 50),
    );
    return flatPage(users);
  }

  @Authorize(USER_RESOURCE, 'list')
  @RpcValidate(FindSimilarRpcDto)
  async findSimilar(req: FindSimilarRequest): Promise<UsersResponse> {
    const users = await this.userSearch.findSimilar(
      req.userId,
      RpcAuthzService.clampLimit(req.pageSize || req.limit, 5, 50),
    );
    return flatPage(users);
  }
}

/** A single unpaginated page, as Search and FindSimilar return. */
/**
 * The response to an offset page (`page`/`limit`, or an offset token held
 * from before keyset paging) that starts `offset` rows in; its next page
 * token is a keyset one.
 */
function offsetPageResponse(
  users: IUserResponse[],
  total: number,
  offset: number,
  limit: number,
): UsersResponse {
  const served = offset + users.length;
  return {
    users: users.map(toRpcUser),
    total,
    page: Math.floor(offset / limit) + 1,
    limit,
    totalPages: Math.ceil(total / limit),
    totalSize: total,
    nextPageToken:
      users.length && served < total
        ? encodeKeysetPageToken({ after: users[users.length - 1].id, served })
        : '',
  };
}

function flatPage(users: IUserResponse[]): UsersResponse {
  return {
    users: users.map(toRpcUser),
    total: users.length,
    page: 1,
    limit: users.length,
    totalPages: 1,
    totalSize: users.length,
    nextPageToken: '',
  };
}
