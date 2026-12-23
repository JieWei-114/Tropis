import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../../kernel/errors';
import type { Principal } from '../../../kernel/auth/token-verifier.port';
import { ownerId, permissionOf } from './authorize.decorator';
import { AuthorizationService } from './authorization.service';

/**
 * Enforces @Authorize on HTTP routes. Registered after the JWT guard, so
 * `req.user` is the verified principal. A route without it is @Public():
 * HttpAccessCheck refused to boot otherwise.
 */
@Injectable()
export class AuthorizeGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authorization: AuthorizationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const permission = permissionOf(
      this.reflector,
      context.getHandler(),
      context.getClass(),
    );
    if (!permission) return true;
    const req = context.switchToHttp().getRequest<{
      user?: Principal;
      params?: Record<string, string>;
    }>();
    if (!req.user) throw new AppError('UNAUTHORIZED');
    await this.authorization.assert({
      subject: req.user,
      resource: permission.resource,
      action: permission.action,
      owner: ownerId(permission, req.user.userId, req.params),
      transport: 'http',
    });
    return true;
  }
}
