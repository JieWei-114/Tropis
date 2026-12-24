import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  create,
  fromBinary,
  toBinary,
  type DescMessage,
  type MessageInitShape,
} from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { createApi } from '../api';
import { jwt } from '../auth/__tests__/storage';
import {
  CreateUserRequestSchema,
  ListOnboardingResponseSchema,
  ListUsersRequestSchema,
  ListUsersResponseSchema,
  UpdateUserRequestSchema,
  UserSchema,
} from '../gen/user/admin/v1/user_admin_pb';
import {
  InvitationChainSchema,
  ListMembersRequestSchema,
  ListMembersResponseSchema,
} from '../gen/membership/admin/v1/membership_admin_pb';
import { StackSchema } from '../gen/ops/admin/v1/ops_admin_pb';

/** Answers every call with one message and keeps the requests. */
function answer<D extends DescMessage>(schema: D, body: MessageInitShape<D>) {
  const calls: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(new Request(input, init));
      const bytes = toBinary(schema, create(schema, body));
      return new Response(bytes as Uint8Array<ArrayBuffer>, {
        headers: { 'content-type': 'application/proto' },
      });
    }),
  );
  return calls;
}
const sent = async (req: Request) => new Uint8Array(await req.arrayBuffer());

const token = jwt();
const admin = () => {
  const api = createApi({
    rpcBaseUrl: 'http://rpc.test',
    adminRpcBaseUrl: 'http://admin.test',
    restBaseUrl: 'http://api.test',
    tenantId: 'acme',
  });
  api.session.setToken(token);
  return api.admin;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api admin', () => {
  it('is there only for an app that names the admin endpoint', () => {
    expect(
      createApi({ rpcBaseUrl: 'http://a', restBaseUrl: 'http://b' }),
    ).not.toHaveProperty('admin');
  });

  it('pages users on the admin endpoint, with their roles and the session', async () => {
    const calls = answer(ListUsersResponseSchema, {
      users: [{ id: 'u1', name: 'A', roles: ['admin'] }],
      nextPageToken: 'next',
      totalSize: 3,
    });

    const page = await admin().listUsers({ pageSize: 1, pageToken: 'tok' });

    expect(page).toMatchObject({
      users: [{ id: 'u1', roles: ['admin'], status: 'active' }],
      nextPageToken: 'next',
      totalSize: 3,
    });
    expect(calls[0]!.url).toBe(
      'http://admin.test/tropis.user.admin.v1.UserAdminService/ListUsers',
    );
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer ' + token);
    expect(calls[0]!.headers.get('x-tenant-id')).toBe('acme');
    expect(
      fromBinary(ListUsersRequestSchema, await sent(calls[0]!)),
    ).toMatchObject({ pageSize: 1, pageToken: 'tok' });
  });

  it('masks exactly the fields given, so a zero is written', async () => {
    const calls = answer(UserSchema, { id: 'u1' });
    await admin().updateUser('u1', { age: 0, currentPassword: 'mine' });
    const req = fromBinary(UpdateUserRequestSchema, await sent(calls[0]!));
    expect(req).toMatchObject({ id: 'u1', age: 0, currentPassword: 'mine' });
    expect(req.updateMask?.paths).toEqual(['age']);
  });

  it('creates with an idempotency key of its own per call', async () => {
    const calls = answer(UserSchema, { id: 'u1' });
    const body = { name: 'A', email: 'a@b.co', password: 'pass1234' };
    await admin().createUser(body);
    await admin().createUser(body, 'mine');
    const keys = await Promise.all(
      calls.map(
        async (c) =>
          fromBinary(CreateUserRequestSchema, await sent(c)).idempotencyKey,
      ),
    );
    expect(keys).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), 'mine']);
  });

  it('reads onboarding runs with ISO times, null while unknown', async () => {
    answer(ListOnboardingResponseSchema, {
      available: true,
      running: 1,
      runs: [
        {
          workflowId: 'w1',
          userId: 'u1',
          status: 'RUNNING',
          startTime: timestampFromMs(0),
        },
      ],
    });
    expect(await admin().listOnboardingWorkflows()).toEqual({
      available: true,
      summary: { running: 1, completed: 0 },
      items: [
        {
          workflowId: 'w1',
          userId: 'u1',
          status: 'RUNNING',
          startTime: '1970-01-01T00:00:00.000Z',
          closeTime: null,
        },
      ],
    });
  });

  it('reads what the server runs on', async () => {
    const capability = {
      name: 'cache',
      adapter: 'redis',
      status: 'up',
      required: false,
    };
    answer(StackSchema, {
      role: 'admin',
      status: 'ok',
      capabilities: [capability],
    });
    expect(await admin().getStack()).toEqual({
      role: 'admin',
      status: 'ok',
      capabilities: [capability],
    });
  });

  it('asks whom somebody invited, a page at a time', async () => {
    const calls = answer(ListMembersResponseSchema, {
      available: true,
      members: [{ userId: 'u2', removed: true }],
      nextPageToken: '20',
    });

    const page = await admin().listMembers({ invitedBy: 'u1', pageSize: 20 });

    expect(page).toEqual({
      available: true,
      members: [{ userId: 'u2', name: '', removed: true }],
      nextPageToken: '20',
    });
    expect(
      fromBinary(ListMembersRequestSchema, await sent(calls[0]!)),
    ).toMatchObject({ invitedBy: 'u1', pageSize: 20 });
  });

  it('tells a graph that is switched off from a chain', async () => {
    answer(InvitationChainSchema, { available: false });
    expect(await admin().getInvitationChain('u1')).toEqual({
      available: false,
      member: null,
      inviters: [],
      more: false,
    });
  });
});
