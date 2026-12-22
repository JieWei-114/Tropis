// Error normalization lives in @tropis/sdk; helm code imports it from here so
// every screen maps errors the same way.
import { parseApiError } from '@tropis/sdk';

export { parseApiError };

/**
 * The text to show for any thrown value. An expected error (validation, not
 * found, forbidden) is its own explanation; an unexpected one (a 5xx, an
 * unmapped failure) also carries its trace id, so a report can be looked up
 * in the traces instead of guessed at.
 */
export function errorMessage(err: unknown): string {
  const e = parseApiError(err);
  const unexpected = e.code === 'INTERNAL' || e.status >= 500;
  return unexpected && e.traceId
    ? `${e.message} (trace ${e.traceId})`
    : e.message;
}
