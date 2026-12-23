import type { DescMessage, DescMethod, MessageShape } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import type { Type } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import { rpcFieldViolations } from '../rpc-validation';

/**
 * Checks each request message against the DTO its handler declared with
 * @RpcValidate and rejects an invalid one with VALIDATION_FAILED and a
 * google.rpc.BadRequest field violation per failed rule, before the handler
 * sees it. Innermost in the chain, after authentication and authorization, so
 * an anonymous caller learns nothing about a protected method's input.
 *
 * A streaming method reads its requests from an iterable, one message for a
 * server stream; each is checked as it is read.
 */
export function validationInterceptor(
  dtoOf: (method: DescMethod) => Type<object> | undefined,
): Interceptor {
  return (next) => async (req) => {
    const dto = dtoOf(req.method);
    if (!dto) return next(req);
    if (req.stream) {
      return next({
        ...req,
        message: checked(req.message, req.method.input, dto),
      });
    }
    check(req.message, req.method.input, dto);
    return next(req);
  };
}

function check(
  message: MessageShape<DescMessage>,
  input: DescMessage,
  dto: Type<object>,
): void {
  const violations = rpcFieldViolations(input, message, dto);
  if (violations.length) throw AppError.validation(violations);
}

async function* checked(
  messages: AsyncIterable<MessageShape<DescMessage>>,
  input: DescMessage,
  dto: Type<object>,
): AsyncIterable<MessageShape<DescMessage>> {
  for await (const message of messages) {
    check(message, input, dto);
    yield message;
  }
}
