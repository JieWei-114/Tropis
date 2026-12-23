import { IQuery, QueryHandler, IQueryHandler } from '@nestjs/cqrs';
import type { KeysetPosition } from '../../../kernel/pagination';
import { UserRepository } from '../repositories/user.repository';
import { UserTransformer } from '../transformers/user.transformer';
import { IUserResponse } from '../interfaces/user.interface';
import { TenantContext } from '../../../kernel/tenant/tenant.context';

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
