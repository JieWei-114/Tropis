import type { ConfigService } from '@nestjs/config';
import { envSchemaFor } from '../../../config/env.validation';
import { temporalEndpoint } from '../adapters/temporal/temporal-connection';

const validate = (env: Record<string, string>) =>
  envSchemaFor('worker').validate(
    { NODE_ENV: 'development', USER_DATA_KEY: 'x'.repeat(43), ...env },
    { allowUnknown: true },
  );

const endpoint = (env: Record<string, string>) => {
  const value = validate(env).value as Record<string, string>;
  return temporalEndpoint({
    get: (k: string) => value[k],
    getOrThrow: (k: string) => value[k],
  } as unknown as ConfigService);
};

describe('temporalEndpoint', () => {
  it('is plaintext without a key unless configured', () => {
    expect(endpoint({})).toEqual({ address: 'localhost:7233', tls: false });
  });

  it('carries the API key over TLS, against the configured CA', () => {
    expect(
      endpoint({ TEMPORAL_TLS: 'true', TEMPORAL_API_KEY: 'key' }),
    ).toMatchObject({ tls: true, apiKey: 'key' });
    expect(
      endpoint({ TEMPORAL_TLS: 'true', TEMPORAL_TLS_CA: 'a\\nb' }).tls,
    ).toEqual({ serverRootCACertificate: Buffer.from('a\nb') });
  });

  // The key is a bearer token: in plaintext anyone on the path could reuse it.
  it('refuses an API key without TLS', () => {
    expect(validate({ TEMPORAL_API_KEY: 'key' }).error?.message).toMatch(
      /TEMPORAL_API_KEY needs TEMPORAL_TLS=true/,
    );
    expect(validate({ TEMPORAL_API_KEY: '' }).error).toBeUndefined();
  });
});
