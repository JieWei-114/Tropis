/**
 * TLS for a datastore connection. The server certificate is always verified:
 * against `ca` (PEM, `\\n` escapes allowed, as an env var carries it) when
 * set, or the system roots otherwise. There is no "TLS without checking"
 * option, since an attacker in the middle would then hold the connection.
 */
export function verifiedTls(ca?: string): {
  rejectUnauthorized: true;
  ca?: string;
} {
  return ca
    ? { rejectUnauthorized: true, ca: ca.replace(/\\n/g, '\n') }
    : { rejectUnauthorized: true };
}
