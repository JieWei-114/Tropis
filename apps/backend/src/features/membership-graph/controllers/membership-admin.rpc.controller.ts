import type { MessageInitShape } from '@bufbuild/protobuf';
import type { HandlerContext, ServiceImpl } from '@connectrpc/connect';
import { UserService } from '../../../foundation/user/services/user.service';
import {
  MembershipAdminService,
  type GetInvitationChainRequest,
  type InvitationChainSchema,
  type ListMembersRequest,
  type ListMembersResponseSchema,
  type MemberSchema,
} from '../../../gen/membership/admin/v1/membership_admin_pb';
import { CapabilityDisabledError } from '../../../infrastructure/capability';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import {
  decodeOffsetPageToken,
  encodeOffsetPageToken,
  resolvePageSize,
} from '../../../kernel/pagination';
import { Authorize } from '../../../transport/http/authz/authorize.decorator';
import { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import { RpcService } from '../../../transport/rpc/rpc-service.decorator';
import {
  MAX_INVITATION_HOPS,
  MEMBERSHIP_RESOURCE,
} from '../constants/membership-graph.constants';
import { MembershipGraphService } from '../services/membership-graph.service';

type Member = MessageInitShape<typeof MemberSchema>;

/**
 * tropis.membership.admin.v1.MembershipAdminService: who is in the caller's own
 * tenant and who invited whom (policy/authz.rego, resource `membership`). The
 * graph holds ids only; the names come from the user store, as they are now.
 */
@RpcService(MembershipAdminService)
export class MembershipAdminRpcController implements ServiceImpl<
  typeof MembershipAdminService
> {
  constructor(
    private readonly membership: MembershipGraphService,
    private readonly users: UserService,
    private readonly authz: RpcAuthzService,
  ) {}

  @Authorize(MEMBERSHIP_RESOURCE, 'read')
  async listMembers(
    req: ListMembersRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof ListMembersResponseSchema>> {
    const { tenantId } = this.authz.caller(ctx);
    const offset = decodeOffsetPageToken(req.pageToken);
    if (offset === undefined) {
      throw AppError.validation([
        { field: 'page_token', description: 'page_token is not valid' },
      ]);
    }
    const size = resolvePageSize(req.pageSize);
    // One more than asked for says whether another page exists.
    const page = { limit: size + 1, offset };
    const ids = await unlessDisabled(() =>
      req.invitedBy
        ? this.membership.invitedBy(tenantId, req.invitedBy, page)
        : this.membership.membersOf(tenantId, page),
    );
    if (!ids) return { available: false };
    return {
      available: true,
      members: await this.named(tenantId, ids.slice(0, size)),
      nextPageToken:
        ids.length > size ? encodeOffsetPageToken(offset + size) : '',
    };
  }

  @Authorize(MEMBERSHIP_RESOURCE, 'read')
  async getInvitationChain(
    req: GetInvitationChainRequest,
    ctx: HandlerContext,
  ): Promise<MessageInitShape<typeof InvitationChainSchema>> {
    const { tenantId } = this.authz.caller(ctx);
    const ids = await unlessDisabled(() =>
      this.membership.invitationChain(tenantId, req.userId),
    );
    if (!ids) return { available: false };
    const [member, ...inviters] = await this.named(tenantId, [
      req.userId,
      ...ids,
    ]);
    if (member.removed) throw new AppError('USER_NOT_FOUND');
    // A chain of the full length may go on, which one more step tells.
    const last = ids.at(-1);
    const more =
      ids.length === MAX_INVITATION_HOPS && last
        ? (await this.membership.invitationChain(tenantId, last, 1)).length > 0
        : false;
    return { available: true, member, inviters, more };
  }

  /** `ids` with the names their accounts have now, in the same order. */
  private async named(
    tenantId: TenantId,
    ids: readonly string[],
  ): Promise<Member[]> {
    const users = await this.users.findManyByIds(tenantId, ids);
    const names = new Map(users.map((u) => [u.id, u.name]));
    return ids.map((userId) => ({
      userId,
      name: names.get(userId) ?? '',
      removed: !names.has(userId),
    }));
  }
}

/** Undefined when the graph is switched off; an outage is still an error. */
async function unlessDisabled<T>(
  read: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof CapabilityDisabledError) return undefined;
    throw err;
  }
}
