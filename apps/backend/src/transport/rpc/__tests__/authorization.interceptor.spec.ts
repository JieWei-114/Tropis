import { Code, ConnectError, createContextValues } from '@connectrpc/connect';
import { AuthorizationService } from '../../http/authz/authorization.service';
import type { ResourceOwner } from '../../http/authz/authorize.decorator';
import { toTenantId } from '../../../kernel/keyspace';
import { HealthService } from '../../../gen/health/v1/health_pb';
import type { PolicyPort } from '../../../infrastructure/policy/policy.port';
import {
  DENIED,
  policyMock,
} from '../../../infrastructure/policy/__tests__/policy-doubles';
import { authorizationInterceptor } from '../interceptors/authorization.interceptor';
import { errorsInterceptor } from '../interceptors/errors.interceptor';
import { RPC_CREDENTIALS, type RpcCredentials } from '../rpc-authz.service';
import { PUBLIC_ACCESS, SERVICE_ACCESS, type RpcAccess } from '../rpc-access';

const permission = (
  resource: string,
  action: string,
  owner?: ResourceOwner,
): RpcAccess => ({
  kind: 'permission',
  permission: { resource, action, owner },
});

const principal = {
  userId: 'u1',
  email: 'a@example.com',
  roles: ['viewer'],
  tenantId: toTenantId('acme'),
  jti: 'j',
  exp: 0,
};

describe('authorizationInterceptor', () => {
  const run = async (
    access: RpcAccess | undefined,
    credentials: RpcCredentials,
    allow = true,
    message: object = {},
  ) => {
    const policy = policyMock();
    if (!allow) policy.decide.mockResolvedValue(DENIED);
    const next = jest.fn().mockResolvedValue({ ok: true });
    const values = createContextValues();
    values.set(RPC_CREDENTIALS, credentials);
    const call = errorsInterceptor(
      authorizationInterceptor(
        new AuthorizationService(
          policy as unknown as PolicyPort,
          { record: jest.fn() } as never,
        ),
        () => access,
      )(next as never),
    );
    const result = await (call as (req: unknown) => Promise<unknown>)({
      method: HealthService.method.check,
      contextValues: values,
      message,
    }).catch((e: unknown) => e);
    return { result, policy, next };
  };

  it.each([PUBLIC_ACCESS, SERVICE_ACCESS])(
    'passes a %p method through without a caller',
    async (access) => {
      const { result, policy, next } = await run(access, {});
      expect(result).toEqual({ ok: true });
      expect(policy.decide).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalled();
    },
  );

  // Closed by default: a method nobody classified (one the class does not
  // implement) still needs a verified caller.
  it('requires a caller for a method with no declared access', async () => {
    const { result, next } = await run(undefined, {});
    expect((result as ConnectError).code).toBe(Code.Unauthenticated);
    expect(next).not.toHaveBeenCalled();
    const ok = await run(undefined, { token: 't', principal });
    expect(ok.result).toEqual({ ok: true });
    expect(ok.policy.decide).not.toHaveBeenCalled();
  });

  it('rejects a protected method without a caller, or when the policy denies', async () => {
    const anonymous = await run(permission('user', 'read'), {});
    expect((anonymous.result as ConnectError).code).toBe(Code.Unauthenticated);
    expect(anonymous.next).not.toHaveBeenCalled();

    const { result, policy, next } = await run(
      permission('user', 'delete'),
      { token: 't', principal },
      false,
    );
    expect(policy.decide).toHaveBeenCalledWith({
      subject: { id: 'u1', tenant: 'acme', roles: ['viewer'] },
      action: 'delete',
      resource: { type: 'user' },
    });
    expect((result as ConnectError).code).toBe(Code.PermissionDenied);
    expect(next).not.toHaveBeenCalled();
  });

  // The policy refuses an owned resource without an owner.
  it.each([
    ['the caller', 'caller' as const, {}, { owner: 'u1' }],
    ['the user a field names', { field: 'id' }, { id: 'u2' }, { owner: 'u2' }],
    ['nobody when the field is empty', { field: 'id' }, { id: '' }, {}],
  ])('names %s as the owner', async (_who, owner, message, expected) => {
    const { policy } = await run(
      permission('account', 'read', owner),
      { token: 't', principal },
      true,
      message,
    );
    expect(policy.decide).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: { type: 'account', ...expected },
      }),
    );
  });
});
