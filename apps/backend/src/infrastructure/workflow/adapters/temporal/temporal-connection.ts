import type { ConfigService } from '@nestjs/config';
import { verifiedTls } from '../../../connections/tls';

/** What the client's and the worker's connection share (TEMPORAL_*). */
export interface TemporalEndpoint {
  address: string;
  tls: boolean | { serverRootCACertificate: Buffer };
  apiKey?: string;
}

/**
 * Where Temporal is and how to sign in to it. The client and the worker each
 * open their own connection (two SDK packages), from the same settings.
 */
export function temporalEndpoint(config: ConfigService): TemporalEndpoint {
  const { ca } = verifiedTls(config.get<string>('TEMPORAL_TLS_CA'));
  const apiKey = config.get<string>('TEMPORAL_API_KEY');
  return {
    address: config.getOrThrow<string>('TEMPORAL_ADDRESS'),
    // Stated even when off: the SDK turns TLS on by itself for an API key.
    tls:
      config.get<string>('TEMPORAL_TLS') === 'true' &&
      (ca ? { serverRootCACertificate: Buffer.from(ca) } : true),
    ...(apiKey && { apiKey }),
  };
}
