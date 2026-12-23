import { Code, ConnectError, createContextValues } from '@connectrpc/connect';
import { AuthorizationService } from '../../http/authz/authorization.service';
import { toTenantId } from '../../../kernel/keyspace';
import { HealthService } from '../../../gen/health/v1/health_pb';
import type { PolicyPort } from '../../../infrastructure/policy/policy.port';
import { authorizationInterceptor } from '../interceptors/authorization.interceptor';
import { errorsInterceptor } from '../interceptors/errors.interceptor';
import { RPC_CREDENTIALS, type RpcCredentials } from '../rpc-authz.service';
import { PUBLIC_ACCESS, SERVICE_ACCESS, type RpcAccess } from '../rpc-access';

const permission = (resource: string, action: string): RpcAccess => ({
  kind: 'permission',
  permission: { resource, action },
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
  ) => {
    const policy = { allow: jest.fn().mockResolvedValue(allow) };
    const next = jest.fn().mockResolvedValue({ ok: true });
    const values = createContextValues();
    values.set(RPC_CREDENTIALS, credentials);
    const call = errorsInterceptor(
      authorizationInterceptor(
        new AuthorizationService(policy as unknown as PolicyPort),
        () => access,
      )(next as never),
    );
    const result = await (call as (req: unknown) => Promise<unknown>)({
      method: HealthService.method.check,
      contextValues: values,
    }).catch((e: unknown) => e);
    return { result, policy, next };
  };

  it.each([PUBLIC_ACCESS, SERVICE_ACCESS])(
    'passes a %p method through without a caller',
    async (access) => {
      const { result, policy, next } = await run(access, {});
      expect(result).toEqual({ ok: true });
      expect(policy.allow).not.toHaveBeenCalled();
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
    expect(ok.policy.allow).not.toHaveBeenCalled();
  });

  it('rejects an unauthenticated call to a protected method', async () => {
    const { result, next } = await run(permission('user', 'read'), {});
    expect((result as ConnectError).code).toBe(Code.Unauthenticated);
    expect(next).not.toHaveBeenCalled();
  });

  it('asks the policy with the caller roles and denies', async () => {
    const { result, policy, next } = await run(
      permission('user', 'delete'),
      { token: 't', principal },
      false,
    );
    expect(policy.allow).toHaveBeenCalledWith({
      roles: ['viewer'],
      resource: 'user',
      action: 'delete',
    });
    expect((result as ConnectError).code).toBe(Code.PermissionDenied);
    expect(next).not.toHaveBeenCalled();
  });

  it('runs the handler when the policy allows', async () => {
    const { result, next } = await run(permission('user', 'read'), {
      token: 't',
      principal,
    });
    expect(result).toEqual({ ok: true });
    expect(next).toHaveBeenCalled();
  });
});
