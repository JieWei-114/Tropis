import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import {
  CreateTenantRequestSchema,
  ListTenantsRequestSchema,
  UpdateTenantRequestSchema,
} from '../../../gen/tenant/admin/v1/tenant_admin_pb';
import { shippedPolicy } from '../../../infrastructure/policy/__tests__/policy-doubles';
import { AuthorizationService } from '../../../transport/http/authz/authorization.service';
import { toConnectError } from '../../../transport/rpc/rpc-errors';
import {
  rpcContextFor,
  withAuthorization,
  type RpcCalls,
} from '../../../transport/rpc/testing/rpc-test-context';
import {
  credentialsFor,
  signAccessToken,
} from '../../auth/__tests__/token-fixtures';
import { TenantAdminRpcController } from '../controllers/tenant-admin.rpc.controller';

const tenant = (id: string) => ({
  id,
  name: id.toUpperCase(),
  status: 'active',
  selfSignup: false,
});

const as = (role: string) =>
  rpcContextFor(
    credentialsFor(signAccessToken({ sub: 'op-1', roles: [role] as never })),
  );
const operator = () => as('operator');

const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => 'ok',
    (err: unknown) => toConnectError(err).code,
  );

describe('TenantAdminRpcController', () => {
  let tenants: Record<'list' | 'create' | 'update', jest.Mock>;
  let controller: RpcCalls<TenantAdminRpcController>;

  beforeEach(async () => {
    tenants = {
      list: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue(tenant('acme')),
      update: jest.fn().mockResolvedValue(tenant('acme')),
    };
    controller = withAuthorization(
      new TenantAdminRpcController(tenants as never),
      new AuthorizationService(await shippedPolicy(), {
        record: jest.fn(),
      } as never),
    );
  });

  // Tenants are above any one of them, so its admin has no say here.
  it('is for operators only', async () => {
    const list = (role: string) =>
      codeOf(
        controller.listTenants(create(ListTenantsRequestSchema), as(role)),
      );
    expect(await list('admin')).toBe(Code.PermissionDenied);
    expect(await list('member')).toBe(Code.PermissionDenied);
    expect(await list('operator')).toBe('ok');
    expect(
      await codeOf(
        controller.createTenant(
          create(CreateTenantRequestSchema, { id: 'acme', name: 'Acme' }),
          as('admin'),
        ),
      ),
    ).toBe(Code.PermissionDenied);
    expect(tenants.create).not.toHaveBeenCalled();
  });

  it('pages the registry, asking one row past the page', async () => {
    tenants.list.mockResolvedValueOnce(['a', 'b', 'c'].map(tenant));
    const first = await controller.listTenants(
      create(ListTenantsRequestSchema, { pageSize: 2 }),
      operator(),
    );
    expect(first.tenants?.map((t) => t.id)).toEqual(['a', 'b']);
    expect(tenants.list).toHaveBeenLastCalledWith(0, 3);

    tenants.list.mockResolvedValueOnce([tenant('c')]);
    const last = await controller.listTenants(
      create(ListTenantsRequestSchema, {
        pageSize: 2,
        pageToken: first.nextPageToken,
      }),
      operator(),
    );
    expect(tenants.list).toHaveBeenLastCalledWith(2, 3);
    expect(last.nextPageToken).toBe('');
  });

  it('registers a tenant, closed to sign-up unless asked', async () => {
    await controller.createTenant(
      create(CreateTenantRequestSchema, { id: 'acme', name: 'Acme' }),
      operator(),
    );
    expect(tenants.create).toHaveBeenCalledWith({
      id: 'acme',
      name: 'Acme',
      selfSignup: false,
      region: '',
    });
  });

  it('writes the masked fields only, a false flag included', async () => {
    await controller.updateTenant(
      create(UpdateTenantRequestSchema, {
        id: 'acme',
        name: 'ignored',
        status: 'suspended',
        selfSignup: false,
        updateMask: { paths: ['status', 'self_signup'] },
      }),
      operator(),
    );
    expect(tenants.update).toHaveBeenCalledWith('acme', {
      status: 'suspended',
      selfSignup: false,
    });
  });

  it.each([
    ['no mask', { name: 'x' }],
    ['a cleared name', { updateMask: { paths: ['name'] } }],
    ['an unknown path', { updateMask: { paths: ['id'] } }],
    ['an unknown status', { status: 'x', updateMask: { paths: ['status'] } }],
  ])('refuses an update with %s', async (_label, fields) => {
    expect(
      await codeOf(
        controller.updateTenant(
          create(UpdateTenantRequestSchema, { id: 'acme', ...fields }),
          operator(),
        ),
      ),
    ).toBe(Code.InvalidArgument);
    expect(tenants.update).not.toHaveBeenCalled();
  });

  it('refuses ids and tokens that are malformed', async () => {
    expect(
      await codeOf(
        controller.createTenant(
          create(CreateTenantRequestSchema, { id: 'a b', name: 'x' }),
          operator(),
        ),
      ),
    ).toBe(Code.InvalidArgument);
    expect(
      await codeOf(
        controller.listTenants(
          create(ListTenantsRequestSchema, { pageToken: '!' }),
          operator(),
        ),
      ),
    ).toBe(Code.InvalidArgument);
  });
});
