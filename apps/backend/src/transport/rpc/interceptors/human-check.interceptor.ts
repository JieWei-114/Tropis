import type { DescMethod } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import { HEADERS } from '@tropis/shared';
import type { HumanCheckPort } from '../../../infrastructure/human-check/human-check.port';
import { AppError } from '../../../kernel/errors';
import { createLogger } from '../../../kernel/observability/logger';
import { exactClientAddress } from '../rpc-authz.service';

const logger = createLogger('rpc');

/**
 * Refuses a method marked @RequireHumanCheck with HUMAN_CHECK_REQUIRED unless
 * the call proves a person sent it. After the rate limit by address, so a
 * flood of bad tokens is not passed on to the verifier.
 *
 * When the verifier cannot be asked the call goes through, logged: its outage
 * would otherwise close sign-up, and the limits per address and tenant still
 * hold. Whoever could cause that outage gains only what they had before.
 */
export function humanCheckInterceptor(
  humanCheck: HumanCheckPort,
  actionOf: (method: DescMethod) => string | undefined,
): Interceptor {
  return (next) => async (req) => {
    const action = actionOf(req.method);
    if (!action) return next(req);
    const fields = {
      'rpc.method': req.method.name,
      'human_check.action': action,
    };
    let human = true;
    try {
      human = await humanCheck.verify({
        token: req.header.get(HEADERS.HUMAN_CHECK) ?? '',
        action,
        clientIp: exactClientAddress(req.header, req.contextValues),
      });
    } catch (err) {
      logger.warn(
        'human-check-unavailable',
        'Human check could not be verified; the call is let through',
        fields,
        err,
      );
    }
    if (!human) {
      logger.info(
        'human-check-failed',
        'Call refused by the human check',
        fields,
      );
      throw new AppError('HUMAN_CHECK_REQUIRED');
    }
    return next(req);
  };
}
