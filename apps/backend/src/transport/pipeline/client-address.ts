/**
 * The client address every transport rate-limits by: the right-most
 * X-Forwarded-For hop, the one the single trusted proxy (the gateway's Envoy)
 * appended. Hops to its left are whatever the client sent, so they are never
 * used. Without the header, the connection's own peer address (a caller
 * reaching the pod directly), and 'unknown' only when neither exists. "One
 * trusted proxy" holds because only the gateway may reach the public ports
 * (infra/k8s/base/networkpolicy.yaml, rule 3); a client that could reach the
 * pod directly would choose its own rate-limit bucket.
 */
export function clientAddressOf(
  forwardedFor: string | null | undefined,
  peer: string | undefined,
): string {
  const hops = (forwardedFor ?? '')
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean);
  return hops[hops.length - 1] ?? peer ?? 'unknown';
}
