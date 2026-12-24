import type { DescMessage, MessageShape } from '@bufbuild/protobuf';
import type { Interceptor } from '@connectrpc/connect';
import { AppError } from '../../../kernel/errors';
import { rpcFieldViolations } from '../rpc-validation';

/**
 * Checks each request message against the rules its contract declares
 * (`buf.validate`) and rejects an invalid one with VALIDATION_FAILED and a
 * google.rpc.BadRequest field violation per broken rule, before the handler
 * sees it. Innermost in the chain, after authentication and authorization, so
 * an anonymous caller learns nothing about a protected method's input.
 *
 * A streaming method reads its requests from an iterable, one message for a
 * server stream; each is checked as it is read.
 */
export const validationInterceptor: Interceptor = (next) => (req) => {
  if (req.stream) {
    return next({ ...req, message: checked(req.message, req.method.input) });
  }
  check(req.message, req.method.input);
  return next(req);
};

function check(message: MessageShape<DescMessage>, input: DescMessage): void {
  const violations = rpcFieldViolations(input, message);
  if (violations.length) throw AppError.validation(violations);
}

async function* checked(
  messages: AsyncIterable<MessageShape<DescMessage>>,
  input: DescMessage,
): AsyncIterable<MessageShape<DescMessage>> {
  for await (const message of messages) {
    check(message, input);
    yield message;
  }
}
