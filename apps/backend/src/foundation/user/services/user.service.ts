import { Injectable, Inject, Optional } from '@nestjs/common';
import {
  CREDENTIAL_ATTEMPTS,
  type CredentialAttempts,
} from '../../../kernel/auth/credential-attempts.port';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { AppError } from '../../../kernel/errors';
import { isValidObjectId } from '../../../kernel/utils/object-id';
import type { TenantId } from '../../../kernel/keyspace';
import { UserRole, UserStatus } from '../constants/user.enums';
import type {
  MemberAccess,
  MemberDirectory,
  ProviderSignup,
} from '../../../kernel/auth/member-directory.port';
import { CredentialsService } from '../../identity/services/credentials.service';
import { UserRepository } from '../repositories/user.repository';
import { UserTransformer } from '../transformers/user.transformer';
import { CreateUserDto } from '../dto/create-user.dto';
import { UpdateUserDto } from '../dto/update-user.dto';
import { ReplaceUserDto } from '../dto/replace-user.dto';
import { USER_ERROR_CODES } from '../constants/user.constants';
import { IUserResponse, IUserAccount } from '../interfaces/user.interface';
import { CreateUserCommand } from '../commands/create-user.command';
import { UpdateUserCommand } from '../commands/update-user.command';
import { DeleteUserCommand } from '../commands/delete-user.command';
import { UpdateRolesCommand } from '../commands/update-roles.command';
import { GetUserQuery } from '../queries/get-user.query';
import {
  ListUsersPageQuery,
  type UsersKeysetPage,
} from '../queries/list-users.query';
import type { KeysetPosition } from '../../../kernel/pagination';
import { TenantContext } from '../../../kernel/tenant/tenant.context';
import { UserErasureService } from './user-erasure.service';
import { SignupPolicyService } from './signup-policy.service';

/** Where to reach a user, and whether they are active (UserService.findRecipient). */
export interface UserRecipient {
  email?: string;
  name?: string;
  status: UserStatus;
}

/** Who asks for an update, for the current-password rule. */
export interface UpdateActor {
  userId: string;
  /** The caller's current password, required to change their own password or email. */
  currentPassword?: string;
  /** The caller's client address, for the login lockout. */
  ip?: string;
}

/** Rejects a malformed user id as not found, before it reaches a query. */
function assertUserId(id: string): void {
  if (!isValidObjectId(id)) throw new AppError(USER_ERROR_CODES.NOT_FOUND);
}

@Injectable()
export class UserService implements MemberDirectory {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
    private readonly userRepo: UserRepository,
    private readonly tenantCtx: TenantContext,
    private readonly signupPolicy: SignupPolicyService,
    private readonly credentials: CredentialsService,
    private readonly erasure: UserErasureService,
    // Absent in the worker role, which loads UserModule without AuthModule
    // and never runs a self-change.
    @Optional()
    @Inject(CREDENTIAL_ATTEMPTS)
    private readonly attempts?: CredentialAttempts,
  ) {}

  // ── Create ─────────────────────────────────────────────────────────
  /**
   * Unauthenticated self sign-up in the current tenant: admitted only when
   * the tenant is registered, active and open to self sign-up, and within the
   * per-address and per-tenant sign-up limits.
   */
  async signUp(dto: CreateUserDto, clientIp: string): Promise<IUserResponse> {
    await this.signupPolicy.assertAllowed(this.tenantCtx.tenant, clientIp);
    return this.create(dto, `ip:${clientIp}`);
  }

  /**
   * First sign-in with an OAuth provider: the same create command as
   * sign-up, so the account gets the default role and identity.user.created reaches
   * every projection. The tenant must accept self sign-up.
   */
  async signUpWithProvider(
    tenantId: TenantId,
    profile: ProviderSignup,
    clientIp: string,
  ): Promise<IUserAccount> {
    return this.tenantCtx.run(tenantId, async () => {
      await this.signupPolicy.assertAllowed(tenantId, clientIp);
      const created: IUserResponse = await this.commandBus.execute(
        new CreateUserCommand(
          profile.name,
          profile.email,
          '',
          undefined,
          undefined,
          { provider: profile.provider, providerId: profile.providerId },
        ),
      );
      const user = await this.userRepo.findById(tenantId, created.id);
      if (!user) throw new AppError(USER_ERROR_CODES.NOT_FOUND);
      return UserTransformer.toAccount(user);
    });
  }

  /**
   * Creates a user without the self sign-up checks (callers holding
   * `user:create`). `requester` scopes the idempotency key: `user:<id>` or
   * `ip:<address>`. `invitedBy` is the user who adds them.
   */
  create(
    dto: CreateUserDto,
    requester: string,
    invitedBy?: string,
  ): Promise<IUserResponse> {
    return this.commandBus.execute(
      new CreateUserCommand(
        dto.name,
        dto.email,
        dto.password,
        dto.age,
        dto.idempotencyKey,
        undefined,
        requester,
        invitedBy,
      ),
    );
  }

  // ── Read ───────────────────────────────────────────────────────────
  /**
   * A keyset page of live users, newest first, continuing after `position`
   * (an AIP-158 page token's). A position whose key is not a user id is
   * VALIDATION_FAILED.
   */
  async findPage(
    limit: number,
    position?: KeysetPosition,
  ): Promise<UsersKeysetPage> {
    if (position && !isValidObjectId(position.after)) {
      throw AppError.validation([
        { field: 'page_token', description: 'page_token is not valid' },
      ]);
    }
    return this.queryBus.execute<ListUsersPageQuery, UsersKeysetPage>(
      new ListUsersPageQuery(limit, position),
    );
  }

  async findById(id: string): Promise<IUserResponse> {
    assertUserId(id);
    return this.queryBus.execute(new GetUserQuery(id));
  }

  /** For a session that names its account; bypasses the profile cache. */
  async findAccountById(
    tenantId: TenantId,
    id: string,
  ): Promise<IUserAccount | null> {
    if (!isValidObjectId(id)) return null;
    const user = await this.userRepo.findById(tenantId, id);
    return user ? UserTransformer.toAccount(user) : null;
  }

  /** For sign-in and trusted lookups; bypasses the profile cache. */
  async findAccountByEmail(
    tenantId: TenantId,
    email: string,
  ): Promise<IUserAccount | null> {
    const user = await this.userRepo.findByEmail(tenantId, email);
    return user ? UserTransformer.toAccount(user) : null;
  }

  /**
   * Status, current roles and token version of a live member of the
   * tenant, or null when the user does not exist there (deleted, or another
   * tenant's id). Read from the store on every call, never from the profile
   * cache: the token verifier decides access with it, and a cache refill
   * racing a role or status change could serve the old values.
   */
  async findMember(
    tenantId: TenantId,
    userId: string,
  ): Promise<MemberAccess | null> {
    if (!isValidObjectId(userId)) return null;
    const access = await this.userRepo.findAccess(tenantId, userId);
    return access
      ? {
          status: access.status,
          roles: access.roles ?? [],
          tokenVersion: access.tokenVersion ?? 0,
        }
      : null;
  }

  /**
   * Where to reach a user, for notification's templates and onboarding's
   * follow-up: read from the store when it is asked (never the profile
   * cache), so a send goes to the address and status the user has then.
   * Null once the account is deleted, or for another tenant's id.
   */
  async findRecipient(
    tenantId: TenantId,
    userId: string,
  ): Promise<UserRecipient | null> {
    if (!isValidObjectId(userId)) return null;
    const user = await this.userRepo.findById(tenantId, userId);
    return user
      ? { email: user.email, name: user.name, status: user.status }
      : null;
  }

  /**
   * The live users among `ids`, in one query (a per-id lookup is an N+1
   * that can exhaust the pool from a single call); deleted ones and other
   * tenants' ids are left out, in no particular order.
   */
  async findManyByIds(
    tenantId: TenantId,
    ids: readonly string[],
  ): Promise<IUserResponse[]> {
    const valid = ids.filter((id) => isValidObjectId(id));
    if (valid.length === 0) return [];
    const users = await this.userRepo.findByIds(tenantId, valid);
    return users.map((u) => UserTransformer.toResponse(u));
  }

  async recordLogin(tenantId: TenantId, userId: string): Promise<void> {
    await this.userRepo.incrementLoginCount(tenantId, userId);
  }

  // ── Update ─────────────────────────────────────────────────────────
  // Accepts both PATCH (UpdateUserDto — partial) and PUT (ReplaceUserDto — full replacement).
  async update(
    id: string,
    dto: UpdateUserDto | ReplaceUserDto,
    actor?: UpdateActor,
  ): Promise<IUserResponse> {
    assertUserId(id);
    if (actor?.userId === id) await this.assertCurrentPassword(id, dto, actor);
    return this.commandBus.execute(
      new UpdateUserCommand(id, dto as UpdateUserCommand['patch']),
    );
  }

  /**
   * A user changing their own password or email must give the current
   * password, so a stolen session cannot take the account over. An account
   * without a password (created through an OAuth provider) has none to give.
   */
  private async assertCurrentPassword(
    id: string,
    dto: UpdateUserDto | ReplaceUserDto,
    actor: UpdateActor,
  ): Promise<void> {
    const tenant = this.tenantCtx.tenant;
    const user = await this.userRepo.findById(tenant, id);
    if (!user) throw new AppError(USER_ERROR_CODES.NOT_FOUND);
    const changesEmail =
      dto.email !== undefined && dto.email.toLowerCase() !== user.email;
    if (!dto.password && !changesEmail) return;
    if (!(await this.credentials.hasPassword(tenant, id))) return;
    await this.verifyCurrentPassword(
      id,
      user.email,
      actor.currentPassword ?? '',
      actor.ip ?? 'unknown',
    );
  }

  /** The one place a self-change checks the current password. */
  private async verifyCurrentPassword(
    id: string,
    email: string,
    given: string,
    ip: string,
  ): Promise<void> {
    const tenant = this.tenantCtx.tenant;
    const check = async () =>
      !!given && (await this.credentials.verifyPassword(tenant, id, given));
    const matches = this.attempts
      ? await this.attempts.attempt(tenant, email, ip, check)
      : await check();
    if (!matches) {
      throw new AppError('AUTH_CURRENT_PASSWORD_REQUIRED');
    }
  }

  // ── Roles ──────────────────────────────────────────────────────────
  /**
   * Replaces a user's roles (UpdateRolesCommand: outbox event, token
   * version bump, last-admin guard). Callers must check `manage_roles`.
   */
  async updateRoles(id: string, roles: UserRole[]): Promise<UserRole[]> {
    assertUserId(id);
    return this.commandBus.execute(new UpdateRolesCommand(id, roles));
  }

  // ── Delete ─────────────────────────────────────────────────────────
  async delete(id: string): Promise<void> {
    assertUserId(id);
    await this.commandBus.execute(new DeleteUserCommand(id));
  }

  /** Removes a deleted user's personal data now, ahead of the retention period. */
  async erase(id: string): Promise<void> {
    assertUserId(id);
    await this.erasure.erase(this.tenantCtx.tenant, id);
  }
}
