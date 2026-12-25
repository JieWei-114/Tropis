import { Code } from '@connectrpc/connect';
import { RpcAuthzService, rpcClientAddress } from '../rpc-authz.service';
import type { PolicyPort } from '../../../infrastructure/policy/policy.port';
import {
  DENIED,
  policyMock,
  type PolicyMock,
} from '../../../infrastructure/policy/__tests__/policy-doubles';
import { AuthorizationService } from '../../http/authz/authorization.service';
import {
  bearer,
  rpcContextFor,
  rpcTestContext,
} from '../testing/rpc-test-context';
import {
  TEST_TENANT,
  signAccessToken,
  UNTRUSTED_JWT_KEY,
  testTokenVerifier,
  type TestVerifier,
} from '../../../foundation/auth/__tests__/token-fixtures';
import {
  UserRole,
  UserStatus,
} from '../../../foundation/user/constants/user.enums';

describe('RpcAuthzService', () => {
  let authz: RpcAuthzService;
  let policy: PolicyMock;
  let t: TestVerifier;

  const build = (
    status: UserStatus | null = UserStatus.ACTIVE,
    roles: UserRole[] = [UserRole.ADMIN],
  ) => {
    t = testTokenVerifier(status, roles);
    authz = new RpcAuthzService(
      t.verifier,
      new AuthorizationService(
        policy as unknown as PolicyPort,
        { record: jest.fn() } as never,
      ),
    );
  };

  beforeEach(() => {
    policy = policyMock();
    build();
  });

  it.each([
    ['a missing token', undefined, 'Missing authorization token'],
    [
      'a token that does not verify',
      bearer(signAccessToken({}, {}, UNTRUSTED_JWT_KEY)),
      expect.any(String) as string,
    ],
  ])('rejects %s', async (_case, headers, rawMessage) => {
    const ctx = await rpcTestContext(authz, headers);
    expect(() => authz.caller(ctx)).toThrow(
      expect.objectContaining({
        code: Code.Unauthenticated,
        rawMessage,
      }) as Error,
    );
  });

  // Reproduces the gap: RPC used to check only signature and expiry, so a
  // logged-out token and a suspended account kept working over RPC.
  it('rejects the token of a suspended account', async () => {
    build(UserStatus.INACTIVE);
    const ctx = await rpcTestContext(authz, bearer(signAccessToken()));
    expect(() => authz.caller(ctx)).toThrow(
      expect.objectContaining({
        code: Code.Unauthenticated,
        rawMessage: 'The account is not active.',
      }) as Error,
    );
  });

  it('requires a further permission from inside a handler', async () => {
    build(UserStatus.ACTIVE, [UserRole.VIEWER]);
    policy.decide.mockResolvedValue(DENIED);
    const ctx = await rpcTestContext(
      authz,
      bearer(signAccessToken({ sub: 'u1', roles: ['viewer'] })),
    );
    await expect(
      authz.assert(authz.caller(ctx), 'account', 'set_status', 'u1'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(policy.decide).toHaveBeenCalledWith({
      subject: { id: 'u1', tenant: TEST_TENANT, roles: ['viewer'] },
      action: 'set_status',
      resource: { type: 'account', owner: 'u1' },
    });
  });

  // Reproduces the gap: the first X-Forwarded-For hop is whatever the client
  // sent, so rotating it defeated every per-address limit.
  it('takes the client address the trusted proxy appended (right-most hop)', () => {
    const at = (headers: Record<string, string>) =>
      rpcClientAddress(rpcContextFor({}, headers));
    expect(at({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 10.0.0.7' })).toBe(
      '10.0.0.7',
    );
    expect(at({ 'x-forwarded-for': ' 10.0.0.7 ' })).toBe('10.0.0.7');
    expect(at({ 'x-forwarded-for': '2001:db8:1:2:3::4' })).toBe(
      '2001:db8:1:2::/64',
    );
    expect(at({ 'x-real-ip': '1.1.1.1' })).toBe('unknown');
    expect(at({})).toBe('unknown');
  });

  it('clamps page sizes', () => {
    expect(RpcAuthzService.clampLimit(undefined, 20, 100)).toBe(20);
    expect(RpcAuthzService.clampLimit(0, 20, 100)).toBe(20);
    expect(RpcAuthzService.clampLimit(-5, 20, 100)).toBe(20);
    expect(RpcAuthzService.clampLimit(50, 20, 100)).toBe(50);
    expect(RpcAuthzService.clampLimit(5000, 20, 100)).toBe(100);
  });
});
