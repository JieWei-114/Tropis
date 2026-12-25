import { ExecutionContext, CallHandler } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { defer, of, throwError, firstValueFrom } from 'rxjs';
import { describeAudit } from '../audit-details';
import { AUDITED_KEY } from '../audited.decorator';
import { AuditInterceptor } from '../audit.interceptor';
import { AuditLogService } from '../audit-log.service';
import { AUDIT_OUTCOME } from '../audit.constants';

describe('AuditInterceptor', () => {
  let interceptor: AuditInterceptor;
  let reflector: { getAllAndOverride: jest.Mock };
  let auditLog: { record: jest.Mock };

  const next = (result$ = of('ok')): CallHandler => ({
    handle: jest.fn().mockReturnValue(result$),
  });

  const httpContext = (req: unknown): ExecutionContext =>
    ({
      getType: () => 'http',
      getHandler: () => function login() {},
      getClass: () => class AuthController {},
      switchToHttp: () => ({ getRequest: () => req }),
    }) as unknown as ExecutionContext;

  const nonHttpContext = (): ExecutionContext =>
    ({
      getType: () => 'ws',
      getHandler: () => function update() {},
      getClass: () => class NotificationGateway {},
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    reflector = { getAllAndOverride: jest.fn() };
    auditLog = { record: jest.fn() };
    interceptor = new AuditInterceptor(
      reflector as unknown as Reflector,
      auditLog as unknown as AuditLogService,
    );
  });

  it.each([
    [
      'a handler without @Audited',
      undefined,
      () => httpContext({ method: 'GET', url: '/x' }),
    ],
    // Other transports record their own entries.
    ['a non-HTTP context', 'user.update', nonHttpContext],
  ])('records nothing for %s', async (_case, action, ctx) => {
    reflector.getAllAndOverride.mockReturnValue(action);

    await firstValueFrom(interceptor.intercept(ctx(), next()));

    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the signed-in actor and tenant',
      { user: { userId: 'user-1', tenantId: 'acme' } },
      'user-1',
    ],
    ['an anonymous caller, tenant from the hint', { tenantId: 'acme' }, ''],
  ])('records a success entry for %s', async (_case, who, actorUserId) => {
    reflector.getAllAndOverride.mockReturnValue('auth.logout');
    const req = { method: 'POST', originalUrl: '/api/auth/logout', ...who };

    await firstValueFrom(interceptor.intercept(httpContext(req), next()));

    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.logout',
        actorUserId,
        tenantId: 'acme',
        resource: 'POST /api/auth/logout',
        transport: 'http',
        outcome: AUDIT_OUTCOME.SUCCESS,
        timestamp: expect.any(Date) as unknown,
        traceId: expect.any(String) as unknown,
      }),
    );
  });

  // Reproduces the gap: an OAuth sign-in was not in the trail, and its URL
  // carries the provider's code.
  it('adds what the handler says, and leaves the query out', async () => {
    reflector.getAllAndOverride.mockImplementation((key: string) =>
      key === AUDITED_KEY ? 'auth.oauth_sign_in' : undefined,
    );
    const handler = {
      handle: () =>
        defer(async () => {
          await Promise.resolve();
          describeAudit({ actorUserId: 'user-1', target: 'user-1' });
        }),
    };
    const req = {
      method: 'GET',
      originalUrl: '/api/auth/google/callback?code=secret&state=s',
    };

    await firstValueFrom(interceptor.intercept(httpContext(req), handler));

    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: 'GET /api/auth/google/callback',
        actorUserId: 'user-1',
        target: 'user-1',
      }),
    );
  });

  it('records an error entry and rethrows on handler failure', async () => {
    reflector.getAllAndOverride.mockReturnValue('user.delete');
    const boom = new Error('nope');

    await expect(
      firstValueFrom(
        interceptor.intercept(
          httpContext({ method: 'DELETE', url: '/api/users/1' }),
          next(throwError(() => boom)),
        ),
      ),
    ).rejects.toBe(boom);

    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'user.delete',
        outcome: AUDIT_OUTCOME.ERROR,
        error: 'nope',
      }),
    );
  });
});
