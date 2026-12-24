import { SetMetadata } from '@nestjs/common';

export const HUMAN_CHECK_KEY = 'rpc:human-check';

/**
 * A @Public() write that a script would abuse: the call must carry an
 * `x-human-check` token solved for `action`
 * (interceptors/human-check.interceptor.ts). `action` is part of the contract
 * with the client, whose widget names it; letters, digits, `_` and `-`, at
 * most 32, as Turnstile takes it.
 */
export const RequireHumanCheck = (action: string): MethodDecorator => {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(action)) {
    throw new Error(`Invalid human check action ${JSON.stringify(action)}`);
  }
  return SetMetadata(HUMAN_CHECK_KEY, action);
};
