import { ExecutionContext } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import {
  OAuthConfiguredGuard,
  OAUTH_PROVIDER_KEY,
} from '../guards/oauth-configured.guard';

/**
 * Pins the "not configured is not an auth failure" contract: a deployment
 * without OAuth credentials must answer 501 with an actionable code. Left to
 * AuthGuard, the route answers `401 Unauthorized` — indistinguishable from a
 * rejected sign-in, since AuthGuard discards the strategy's fail message.
 */
describe('OAuthConfiguredGuard', () => {
  const context = (provider?: string): ExecutionContext =>
    ({
      getHandler: () => function googleLogin() {},
      getClass: () => class AuthController {},
      __provider: provider,
    }) as unknown as ExecutionContext;

  const build = (provider: string | undefined, env: Record<string, string>) => {
    const reflector = {
      getAllAndOverride: (key: string) =>
        key === OAUTH_PROVIDER_KEY ? provider : undefined,
    } as unknown as Reflector;
    const config = {
      get: (key: string, fallback = '') => env[key] ?? fallback,
    } as unknown as ConfigService;
    return new OAuthConfiguredGuard(reflector, config);
  };

  it('allows non-OAuth routes and configured providers', () => {
    expect(build(undefined, {}).canActivate(context())).toBe(true);
    const configured = build('google', {
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'secret',
    });
    expect(configured.canActivate(context('google'))).toBe(true);
  });

  it('throws 501 with an actionable code unless both credentials are set', () => {
    const guard = build('google', { GOOGLE_CLIENT_ID: 'id-only' });

    try {
      guard.canActivate(context('google'));
      throw new Error('expected the guard to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.code).toBe('OAUTH_NOT_CONFIGURED');
      expect(appErr.httpStatus).toBe(501);
      // The detail must name the variables an operator has to set.
      expect(appErr.detail).toContain('GOOGLE_CLIENT_ID');
      expect(appErr.detail).toContain('GOOGLE_CLIENT_SECRET');
    }
  });
});
