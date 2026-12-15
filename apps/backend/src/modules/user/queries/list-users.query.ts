import { IQuery, QueryHandler, IQueryHandler } from '@nestjs/cqrs';
import type { KeysetPosition } from '@tropis/shared';
import { UserRepository } from '../repositories/user.repository';
import { UserTransformer } from '../transformers/user.transformer';
import { IUserResponse } from '../interfaces/user.interface';
import { TenantContext } from '../../../common/tenant/tenant.context';

export interface PagedUsers {
  data: IUserResponse[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export class ListUsersQuery implements IQuery {
  constructor(
    public readonly page: number = 1,
    public readonly limit: number = 20,
    /** An exact offset (an AIP-158 page token); defaults to the page's. */
    public readonly offset?: number,
  ) {}
}

@QueryHandler(ListUsersQuery)
export class ListUsersHandler implements IQueryHandler<
  ListUsersQuery,
  PagedUsers
> {
  constructor(
    private readonly userRepo: UserRepository,
    private readonly tenantCtx: TenantContext,
  ) {}

  async execute(query: ListUsersQuery): Promise<PagedUsers> {
    const result = await this.userRepo.findAll(
      this.tenantCtx.tenant,
      query.page,
      query.limit,
      query.offset,
    );
    return {
      data: UserTransformer.toResponseList(result.data),
      total: result.total,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages,
    };
  }
}

export interface UsersKeysetPage {
  data: IUserResponse[];
  total: number;
  next: KeysetPosition | null;
}

/** One keyset page of live users, newest first (AIP-158 page tokens). */
export class ListUsersPageQuery implements IQuery {
  constructor(
    public readonly limit: number,
    public readonly position?: KeysetPosition,
  ) {}
}

@QueryHandler(ListUsersPageQuery)
export class ListUsersPageHandler implements IQueryHandler<
  ListUsersPageQuery,
  UsersKeysetPage
> {
  constructor(
    private readonly userRepo: UserRepository,
    private readonly tenantCtx: TenantContext,
  ) {}

  async execute(query: ListUsersPageQuery): Promise<UsersKeysetPage> {
    const page = await this.userRepo.findPage(
      this.tenantCtx.tenant,
      query.limit,
      query.position,
    );
    return {
      data: UserTransformer.toResponseList(page.data),
      total: page.total,
      next: page.next,
    };
  }
}
