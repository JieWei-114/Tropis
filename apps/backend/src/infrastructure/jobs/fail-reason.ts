/** Why a job died, as text: a handler may have thrown anything. */
export function failReason(reason: unknown): string {
  if (reason === undefined || reason === null) return 'unknown';
  if (typeof reason === 'string') return reason;
  return JSON.stringify(reason) ?? 'unknown';
}
