// Error normalization lives in @tropis/sdk; helm code imports it from here so
// every screen maps errors the same way.
import i18n from 'i18next';
import { parseApiError } from '@tropis/sdk';

export { parseApiError };

/**
 * The text to show for any thrown value, in the console's language by its
 * code (`errors.*`); a code without a text of its own shows what the server
 * said, which for those is specific ("Not enough points: …"). An expected
 * error (validation, not found, forbidden) is its own explanation; an
 * unexpected one (a 5xx, an unmapped failure) also carries its trace id, so a
 * report can be looked up in the traces instead of guessed at.
 */
export function errorMessage(err: unknown): string {
  const e = parseApiError(err);
  // INTERNAL without a status is an error of the console itself, whose text
  // already is in its language.
  const fromServer = e.status > 0 || e.isNetwork;
  let text = e.message;
  if (fromServer && i18n.exists(`errors.${e.code}`)) {
    text = i18n.t(`errors.${e.code}`);
    const fields = e.fieldErrors.map((f) => f.description).join('; ');
    if (fields) text += ` (${fields})`;
  }
  const unexpected = e.code === 'INTERNAL' || e.status >= 500;
  return unexpected && e.traceId
    ? `${text} ${i18n.t('errors.trace', { id: e.traceId })}`
    : text;
}
