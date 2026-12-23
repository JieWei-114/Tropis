import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { permissionOf } from './authorize.decorator';

/**
 * Stops the boot when an HTTP route declares neither @Authorize nor @Public
 * (or both), as the RPC server does for its methods. The JWT guard already
 * keeps such a route from anonymous callers; what it cannot know is that the
 * author forgot to say which signed-in callers may use it.
 */
@Injectable()
export class HttpAccessCheck implements OnApplicationBootstrap {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly reflector: Reflector,
  ) {}

  onApplicationBootstrap(): void {
    const wrong = this.discovery.getControllers().flatMap(({ metatype }) => {
      if (typeof metatype !== 'function') return [];
      const prototype = metatype.prototype as Record<string, object>;
      return this.scanner
        .getAllMethodNames(prototype)
        .filter((name) => Reflect.hasMetadata(METHOD_METADATA, prototype[name]))
        .map((name) => this.problem(metatype, name, prototype[name]))
        .filter((p) => p !== undefined);
    });
    if (wrong.length > 0) {
      throw new Error(
        `Every HTTP route states who may call it: ${wrong.join('; ')}`,
      );
    }
  }

  private problem(
    owner: { name: string },
    name: string,
    handler: object,
  ): string | undefined {
    const permission = permissionOf(this.reflector, handler, owner);
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(
      IS_PUBLIC_KEY,
      [handler as () => void, owner as unknown as () => void],
    );
    const where = `${owner.name}.${name}`;
    if (permission && isPublic) {
      return `${where} declares both @Authorize and @Public`;
    }
    if (!permission && !isPublic) {
      return `${where} declares neither @Authorize nor @Public`;
    }
    return undefined;
  }
}
