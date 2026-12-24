import { create } from '@bufbuild/protobuf';
import type { HandlerContext } from '@connectrpc/connect';
import type { UserService } from '../../../foundation/user/services/user.service';
import {
  GetInvitationChainRequestSchema,
  ListMembersRequestSchema,
} from '../../../gen/membership/admin/v1/membership_admin_pb';
import {
  CapabilityDisabledError,
  CapabilityUnavailableError,
} from '../../../infrastructure/capability';
import { toTenantId } from '../../../kernel/keyspace';
import type { RpcAuthzService } from '../../../transport/rpc/rpc-authz.service';
import { MAX_INVITATION_HOPS } from '../constants/membership-graph.constants';
import { MembershipAdminRpcController } from '../controllers/membership-admin.rpc.controller';
import type { MembershipGraphService } from '../services/membership-graph.service';

const ACME = toTenantId('acme');
const ctx = {} as HandlerContext;

function setup(live: string[]) {
  const graph = {
    membersOf: jest.fn<Promise<string[]>, unknown[]>(),
    invitedBy: jest.fn<Promise<string[]>, unknown[]>(),
    invitationChain: jest.fn<Promise<string[]>, unknown[]>(),
  };
  const users = {
    findManyByIds: (_tenant: string, ids: readonly string[]) =>
      // In no particular order, as the store answers.
      Promise.resolve(
        [...ids]
          .reverse()
          .filter((id) => live.includes(id))
          .map((id) => ({ id, name: `Name of ${id}` })),
      ),
  };
  const controller = new MembershipAdminRpcController(
    graph as unknown as MembershipGraphService,
    users as unknown as UserService,
    { caller: () => ({ tenantId: ACME }) } as unknown as RpcAuthzService,
  );
  return {
    graph,
    list: (req: {
      pageSize?: number;
      pageToken?: string;
      invitedBy?: string;
    }) => controller.listMembers(create(ListMembersRequestSchema, req), ctx),
    chain: (userId: string) =>
      controller.getInvitationChain(
        create(GetInvitationChainRequestSchema, { userId }),
        ctx,
      ),
  };
}

const named = (userId: string) => ({
  userId,
  name: `Name of ${userId}`,
  removed: false,
});
const gone = (userId: string) => ({ userId, name: '', removed: true });

describe('MembershipAdminRpcController', () => {
  it('names the inviters nearest first, a deleted one included', async () => {
    const { graph, chain } = setup(['c', 'a']);
    graph.invitationChain.mockResolvedValue(['b', 'a']);

    await expect(chain('c')).resolves.toEqual({
      available: true,
      member: named('c'),
      inviters: [gone('b'), named('a')],
      more: false,
    });
    expect(graph.invitationChain).toHaveBeenCalledWith(ACME, 'c');
  });

  it('says when a chain goes on past the most it walks', async () => {
    const ids = Array.from({ length: MAX_INVITATION_HOPS }, (_, i) => `i${i}`);
    const { graph, chain } = setup(['c', ...ids]);
    graph.invitationChain
      .mockResolvedValueOnce(ids)
      .mockResolvedValueOnce(['older'])
      .mockResolvedValueOnce(ids)
      .mockResolvedValueOnce([]);

    await expect(chain('c')).resolves.toMatchObject({ more: true });
    await expect(chain('c')).resolves.toMatchObject({ more: false });
  });

  it('has no chain for somebody the tenant does not have', async () => {
    const { graph, chain } = setup([]);
    graph.invitationChain.mockResolvedValue([]);
    await expect(chain('stranger')).rejects.toMatchObject({
      code: 'USER_NOT_FOUND',
    });
  });

  it('pages through the members, and through whom one of them invited', async () => {
    const { graph, list } = setup(['a', 'b', 'c']);
    graph.membersOf.mockImplementation((_tenant, page) => {
      const { limit, offset } = page as { limit: number; offset: number };
      return Promise.resolve(['a', 'b', 'c'].slice(offset, offset + limit));
    });
    graph.invitedBy.mockResolvedValue(['b']);

    const first = await list({ pageSize: 2 });
    expect(first.members).toEqual([named('a'), named('b')]);
    const last = await list({ pageSize: 2, pageToken: first.nextPageToken });
    expect(last).toMatchObject({ members: [named('c')], nextPageToken: '' });

    const invited = await list({ invitedBy: 'a' });
    expect(invited.members).toEqual([named('b')]);
    expect(graph.invitedBy).toHaveBeenCalledWith(ACME, 'a', expect.anything());
    await expect(list({ pageToken: 'made-up' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('answers that the graph is off, and does not hide an outage as that', async () => {
    const { graph, list, chain } = setup(['a']);
    graph.membersOf.mockRejectedValue(new CapabilityDisabledError('graph'));
    graph.invitationChain.mockRejectedValue(
      new CapabilityDisabledError('graph'),
    );
    await expect(list({})).resolves.toEqual({ available: false });
    await expect(chain('a')).resolves.toEqual({ available: false });

    const down = new CapabilityUnavailableError('graph');
    graph.membersOf.mockRejectedValue(down);
    await expect(list({})).rejects.toBe(down);
  });
});
