import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The files of a cert-manager Secret, mounted as the directory MTLS_DIR
 * (infra/k8s/components/mtls): this process's own certificate, and the CA that
 * signs everybody's. A renewed certificate is read at the next start, which
 * Reloader brings about.
 */
export const mtlsFiles = (dir: string) => ({
  ca: join(dir, 'ca.crt'),
  cert: join(dir, 'tls.crt'),
  key: join(dir, 'tls.key'),
});

export interface VerifiedTls {
  rejectUnauthorized: true;
  ca?: string;
  /** Shown to a server that asks who is calling. */
  cert?: string;
  key?: string;
}
export type MutualTls = Required<VerifiedTls>;

/** This process's certificate, and the CA whose certificates it accepts. */
export function mutualTls(dir: string): MutualTls {
  const { ca, cert, key } = mtlsFiles(dir);
  return {
    rejectUnauthorized: true,
    ca: readFileSync(ca, 'utf8'),
    cert: readFileSync(cert, 'utf8'),
    key: readFileSync(key, 'utf8'),
  };
}

/**
 * TLS for a datastore connection. The server certificate is always verified:
 * against `ca` (PEM, `\\n` escapes allowed, as an env var carries it) when
 * set, else against the CA of `mtlsDir`, or the system roots. There is no "TLS
 * without checking" option, since an attacker in the middle would then hold
 * the connection. With `mtlsDir` (MTLS_DIR) this side shows a certificate too.
 */
export function verifiedTls(ca?: string, mtlsDir?: string): VerifiedTls {
  return {
    rejectUnauthorized: true,
    ...(mtlsDir && mutualTls(mtlsDir)),
    ...(ca && { ca: ca.replace(/\\n/g, '\n') }),
  };
}

/**
 * The same for a store whose address says whether it speaks TLS (https://,
 * tls=true): nothing without MTLS_DIR, where its client verifies by itself.
 */
export function mutualTlsFor(
  address: string,
  mtlsDir?: string,
): MutualTls | undefined {
  const speaksTls =
    /^(https|mongodb\+srv):/.test(address) ||
    /[?&](tls|ssl)=true/.test(address);
  return mtlsDir && speaksTls ? mutualTls(mtlsDir) : undefined;
}
