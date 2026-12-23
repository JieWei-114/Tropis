import type { DescMethod } from '@bufbuild/protobuf';
import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { createLogger } from '../../../kernel/observability/logger';
import { RPC_CREDENTIALS } from '../rpc-authz.service';
import { connectCodeString } from './correlation.interceptor';
import { RPC_SERVICE_CALLER } from './service-identity.interceptor';

const logger = createLogger('rpc');

/**
 * One access record per RPC, the RPC counterpart of the pino-http request
 * log: service, method, Connect code and duration, plus the caller (`user.id`
 * of a verified token, `rpc.caller` of an internal service token); trace id
 * and tenant come from the request context. Never the request message or
 * headers.
 *
 * Levels: a failed call is `warn` (a rejection — unauthenticated, denied,
 * rate limited, invalid — is a decision CS traces from; an unexpected error
 * is also logged in full by the errors interceptor). A successful call is
 * `info`, except reads (health, reflection, and methods whose @Authorize
 * action is `read` or `list`), which are `debug`: successful idempotent
 * reads are not logged in production.
 *
 * Inside the correlation interceptor, so the record carries the trace id;
 * outside error mapping, so it sees the code the caller got.
 */
export function accessLogInterceptor(
  isRead: (method: DescMethod) => boolean,
): Interceptor {
  return (next) => async (req) => {
    const start = process.hrtime.bigint();
    const fields = () => {
      const { principal } = req.contextValues.get(RPC_CREDENTIALS);
      return {
        'rpc.service': req.method.parent.typeName,
        'rpc.method': req.method.name,
        'rpc.server.duration': Number(process.hrtime.bigint() - start) / 1e9,
        'user.id': principal?.userId,
        'rpc.caller': req.contextValues.get(RPC_SERVICE_CALLER),
      };
    };
    try {
      const res = await next(req);
      const record = { ...fields(), 'rpc.connect_rpc.error_code': 'ok' };
      if (isRead(req.method)) {
        logger.debug('request-completed', 'RPC completed', record);
      } else {
        logger.info('request-completed', 'RPC completed', record);
      }
      return res;
    } catch (err) {
      const code = err instanceof ConnectError ? err.code : Code.Unknown;
      logger.warn('request-failed', 'RPC failed', {
        ...fields(),
        'rpc.connect_rpc.error_code': connectCodeString(code),
      });
      throw err;
    }
  };
}
