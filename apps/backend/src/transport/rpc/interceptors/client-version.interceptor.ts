import type { Interceptor } from '@connectrpc/connect';
import { HEADERS } from '@tropis/shared';
import { clientVersionCheck } from '../../pipeline/client-version';

/** Refuses apps that are too old (pipeline/client-version.ts). */
export function clientVersionInterceptor(
  minimumVersions: string | undefined,
): Interceptor {
  const check = clientVersionCheck(minimumVersions);
  return (next) => async (req) => {
    check(req.header.get(HEADERS.CLIENT_VERSION));
    return next(req);
  };
}
