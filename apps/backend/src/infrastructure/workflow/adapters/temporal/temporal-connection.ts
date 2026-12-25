import type { ConfigService } from '@nestjs/config';
import { verifiedTls } from '../../../connections/tls';

/** What the client's and the worker's connection share (TEMPORAL_*). */
export interface TemporalEndpoint {
  address: string;
  tls:
    | boolean
    | {
        serverRootCACertificate: Buffer;
        clientCertPair?: { crt: Buffer; key: Buffer };
      };
  apiKey?: string;
}

/**
 * Where Temporal is and how to sign in to it. The client and the worker each
 * open their own connection (two SDK packages), from the same settings.
 */
export function temporalEndpoint(config: ConfigService): TemporalEndpoint {
  const on = config.get<string>('TEMPORAL_TLS') === 'true';
  const { ca, cert, key } = verifiedTls(
    config.get<string>('TEMPORAL_TLS_CA'),
    on ? config.get<string>('MTLS_DIR') : undefined,
  );
  const apiKey = config.get<string>('TEMPORAL_API_KEY');
  return {
    address: config.getOrThrow<string>('TEMPORAL_ADDRESS'),
    // Stated even when off: the SDK turns TLS on by itself for an API key.
    tls:
      on &&
      (ca
        ? {
            serverRootCACertificate: Buffer.from(ca),
            ...(cert &&
              key && {
                clientCertPair: {
                  crt: Buffer.from(cert),
                  key: Buffer.from(key),
                },
              }),
          }
        : true),
    ...(apiKey && { apiKey }),
  };
}
