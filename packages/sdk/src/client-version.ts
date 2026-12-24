import { HEADERS } from '@tropis/shared';

/** Which app this is, for a server that no longer works with old ones. */
export interface ClientIdentity {
  /** `<platform>@<version>`, e.g. `ios@1.4.0`. */
  version: string;
  /**
   * The server refused this version (CLIENT_TOO_OLD). The call still fails;
   * this is where the app asks its user to update.
   */
  onTooOld?: () => void;
}

/** The status only CLIENT_TOO_OLD has (packages/contracts-errors). */
const TOO_OLD = 426;

/**
 * `fetch` that says which app is calling. Without an identity it is `fetch`
 * itself, looked up at each call.
 */
export function clientFetch(
  client: ClientIdentity | undefined,
  impl?: typeof fetch,
): typeof fetch {
  if (!client) return (input, init) => (impl ?? fetch)(input, init);
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set(HEADERS.CLIENT_VERSION, client.version);
    const res = await (impl ?? fetch)(input, { ...init, headers });
    if (res.status === TOO_OLD) client.onTooOld?.();
    return res;
  };
}
