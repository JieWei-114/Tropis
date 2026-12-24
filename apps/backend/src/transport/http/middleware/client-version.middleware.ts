import { Injectable, NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HEADERS } from '@tropis/shared';
import type { NextFunction, Request, Response } from 'express';
import { clientVersionCheck } from '../../pipeline/client-version';

/** Refuses apps that are too old (pipeline/client-version.ts). */
@Injectable()
export class ClientVersionMiddleware implements NestMiddleware {
  private readonly check: ReturnType<typeof clientVersionCheck>;

  constructor(config: ConfigService) {
    this.check = clientVersionCheck(config.get<string>('MIN_CLIENT_VERSIONS'));
  }

  use(req: Request, _res: Response, next: NextFunction): void {
    this.check(req.get(HEADERS.CLIENT_VERSION));
    next();
  }
}
