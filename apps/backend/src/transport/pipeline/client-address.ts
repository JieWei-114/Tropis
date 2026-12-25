import { isIPv6 } from 'net';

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

/**
 * What the limits and the lockout count an address as. An IPv6 customer holds a
 * whole /64, and picks a new address out of it at will, so those count as one;
 * an IPv4 address written as IPv6 (`::ffff:203.0.113.9`, how a dual-stack
 * socket names it) counts as itself.
 */
export function addressBucket(address: string): string {
  const [ip] = address.split('%'); // a link-local zone
  if (!isIPv6(ip)) return address;
  const groups = ipv6Groups(ip);
  const [a, b] = groups.slice(6);
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [a >> 8, a & 0xff, b >> 8, b & 0xff].join('.');
  }
  const network = groups.slice(0, 4).map((g) => g.toString(16));
  return `${network.join(':')}::/64`;
}

/** The eight 16-bit groups of a valid IPv6 address. */
function ipv6Groups(ip: string): number[] {
  const parse = (part: string): number[] =>
    part
      .split(':')
      .filter(Boolean)
      .flatMap((group) => {
        if (!group.includes('.')) return [parseInt(group, 16)];
        const [a, b, c, d] = group.split('.').map(Number);
        return [(a << 8) | b, (c << 8) | d];
      });
  const [head, tail] = ip.split('::').map(parse);
  if (!tail) return head;
  const zeros = Array<number>(8 - head.length - tail.length).fill(0);
  return [...head, ...zeros, ...tail];
}
