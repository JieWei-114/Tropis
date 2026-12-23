import {
  Code,
  ConnectError,
  createClient,
  type Client,
  type Transport,
} from '@connectrpc/connect';
import { createGrpcTransport } from '@connectrpc/connect-node';
import { HEADERS } from '@tropis/shared';
import {
  ERROR_DOMAIN,
  isErrorCode,
  type ErrorCode,
} from '@tropis/contracts-errors';
import { AppError } from '../../../../kernel/errors';
import { ErrorInfoSchema } from '../../../../gen/google/rpc/error_details_pb';
import {
  HmacPurpose as RpcPurpose,
  KeysService,
} from '../../../../gen/keys/internal/v1/keys_pb';
import { probeCapability, type CapabilityHealth } from '../../../capability';
import type { HmacPurpose, KeyedHmacPort } from '../../keyed-hmac.port';
import type {
  RequestSignaturesPort,
  SignedRequest,
  SigningKeyRef,
} from '../../request-signatures.port';
import type { AccessTokenClaims, TokenSignerPort } from '../../token.port';

const HEALTH_TIMEOUT_MS = 2_000;
const CALL_TIMEOUT_MS = 5_000;

const PURPOSES: Record<HmacPurpose, RpcPurpose> = {
  'refresh-token': RpcPurpose.REFRESH_TOKEN,
  'oauth-state': RpcPurpose.OAUTH_STATE,
};

/**
 * Every private-key operation over gRPC to the keys service
 * (services/rust/keys, tropis.keys.internal.v1.KeysService). This process
 * then holds no private key: a compromised backend can use them while it is
 * compromised, and cannot take them away.
 *
 * Every call carries `x-service-token` (KEYS_SERVICE_TOKEN): whoever holds
 * it can open a session as anyone, so it is not the SERVICE_TOKEN that
 * internal callers share.
 *
 * Errors: a refused signature is the AppError of its reason, and an RPC
 * failure that of its ErrorInfo reason, else SERVICE_UNAVAILABLE /
 * GATEWAY_TIMEOUT / BAD_GATEWAY. A raw ConnectError never escapes, so it
 * never reaches a caller as INTERNAL.
 */
export class NativeKeysAdapter {
  readonly tokens: TokenSignerPort;
  readonly hmac: KeyedHmacPort;
  readonly signatures: RequestSignaturesPort;

  constructor(baseUrl: string, serviceToken: string, transport?: Transport) {
    if (!serviceToken) {
      throw new Error(
        'KEYS_ADAPTER=native requires KEYS_SERVICE_TOKEN: the keys service answers only callers that send it',
      );
    }
    const client: Client<typeof KeysService> = createClient(
      KeysService,
      transport ?? createGrpcTransport({ baseUrl }),
    );
    const headers = { [HEADERS.SERVICE_TOKEN]: serviceToken };
    const options = { timeoutMs: CALL_TIMEOUT_MS, headers };

    this.tokens = {
      sign: async (claims: AccessTokenClaims, ttlSeconds: number) => {
        const { token } = await call(() =>
          client.signAccessToken(
            {
              userId: claims.sub,
              email: claims.email,
              tenantId: claims.tenantId,
              tokenId: claims.jti,
              tokenVersion: BigInt(claims.tv),
              ttlSeconds,
            },
            options,
          ),
        );
        return token;
      },
    };

    this.hmac = {
      tag: async (purpose, data) => {
        const { tag } = await call(() =>
          client.tagHmac({ purpose: PURPOSES[purpose], data }, options),
        );
        return tag;
      },
      verify: async (purpose, data, tag) => {
        const { valid } = await call(() =>
          client.verifyHmac({ purpose: PURPOSES[purpose], data, tag }, options),
        );
        return valid;
      },
    };

    this.signatures = {
      issueSecret: async (tenantId, keyId) => {
        const { secret, sealedSecret } = await call(() =>
          client.issueApiKeySecret({ tenantId, keyId }, options),
        );
        return { secret, sealedSecret };
      },
      verify: async (
        request: SignedRequest,
        signature: string,
        key: SigningKeyRef,
      ) => {
        const answer = await call(() =>
          client.verifySignature(
            {
              method: request.method,
              path: request.path,
              timestamp: toUnixSeconds(request.timestamp),
              nonce: request.nonce,
              body: new Uint8Array(request.body),
              keyId: request.keyId,
              signature,
              tenantId: key.tenantId,
              sealedSecret: key.sealedSecret,
            },
            options,
          ),
        );
        if (!answer.valid) {
          throw new AppError(
            isErrorCode(answer.reason) ? answer.reason : 'BAD_GATEWAY',
          );
        }
      },
      /** Any answer (even a refusal) proves the service is serving. */
      health: (): Promise<CapabilityHealth> =>
        probeCapability('native', () =>
          client.verifySignature({}, { timeoutMs: HEALTH_TIMEOUT_MS, headers }),
        ),
    };
  }
}

/** Runs one RPC, turning any failure into the AppError of a catalog code. */
async function call<T>(rpc: () => Promise<T>): Promise<T> {
  try {
    return await rpc();
  } catch (err) {
    if (err instanceof RangeError) throw err;
    throw toAppError(err);
  }
}

function toAppError(err: unknown): AppError {
  const connect = ConnectError.from(err);
  const reason = connect
    .findDetails(ErrorInfoSchema)
    .find((d) => d.domain === ERROR_DOMAIN)?.reason;
  if (reason && isErrorCode(reason)) {
    return new AppError(reason, { cause: err });
  }
  return new AppError(fallbackCode(connect), { cause: err });
}

/** Socket errors connect-node reports as Internal, though nothing answered. */
const UNREACHABLE = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EPIPE',
]);

function isUnreachable(err: ConnectError): boolean {
  const cause = err.cause as { code?: unknown } | undefined;
  return typeof cause?.code === 'string' && UNREACHABLE.has(cause.code);
}

function fallbackCode(err: ConnectError): ErrorCode {
  const { code } = err;
  if (code === Code.Unavailable || isUnreachable(err)) {
    return 'SERVICE_UNAVAILABLE';
  }
  if (code === Code.DeadlineExceeded) return 'GATEWAY_TIMEOUT';
  return 'BAD_GATEWAY';
}

function toUnixSeconds(timestamp: string): bigint {
  if (!/^-?\d+$/.test(timestamp)) {
    throw new RangeError(
      `Signing timestamp must be integer seconds, got ${timestamp}`,
    );
  }
  return BigInt(timestamp);
}
