import type { DescMethod } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import { createLogger } from '../../../kernel/observability/logger';
import { errorsCounter } from '../../../kernel/observability/metrics';
import { mapRpcError } from '../rpc-errors';

const logger = createLogger('rpc');

/**
 * Maps whatever a handler (or an inner interceptor) throws to a ConnectError
 * built from the error catalog (rpc-errors.ts), so domain errors keep their
 * meaning on the wire. An error no thrower anticipated reaches the caller as
 * INTERNAL with the generic message; the original is logged here with the
 * trace id. A streaming handler runs while its messages are read, after the
 * call itself was answered, so its errors are mapped there.
 */
export const errorsInterceptor: Interceptor = (next) => async (req) => {
  try {
    const res = await next(req);
    return res.stream
      ? { ...res, message: mapped(res.message, req.method) }
      : res;
  } catch (err) {
    throw toWire(err, req.method);
  }
};

async function* mapped<T>(
  messages: AsyncIterable<T>,
  method: DescMethod,
): AsyncIterable<T> {
  try {
    yield* messages;
  } catch (err) {
    throw toWire(err, method);
  }
}

function toWire(err: unknown, method: DescMethod): Error {
  const mapped = mapRpcError(err);
  errorsCounter().inc({ transport: 'rpc', code: mapped.code });
  if (mapped.unexpected) {
    logger.error(
      'unhandled-error',
      'Unhandled error answered as INTERNAL',
      err,
      {
        'rpc.service': method.parent.typeName,
        'rpc.method': method.name,
      },
    );
  }
  return mapped.error;
}
