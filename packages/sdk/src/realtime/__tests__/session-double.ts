import { vi } from 'vitest';
import type { RefreshOutcome } from '../../auth/refresh';
import type { Session } from '../../auth/session';
import { createTokenStore } from '../../auth/token';
import { jwt } from '../../auth/__tests__/storage';

/** A real token store, signed in, with a refresh whose answers a test sets. */
export function sessionDouble(token: string | null = jwt()) {
  const tokens = createTokenStore();
  if (token) tokens.setToken(token);
  const outcome = vi.fn(
    (): Promise<RefreshOutcome> => Promise.resolve({ status: 'ended' }),
  );
  const session: Session = {
    ...tokens,
    refresh: Object.assign(() => Promise.resolve(null), { outcome }),
  };
  return { session, outcome };
}
