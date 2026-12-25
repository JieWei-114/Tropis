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
import { mutualTlsFor } from '../../../connections/tls';
import { DataCipher, type DataKeysPort } from '../../data-keys.port';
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

/** The tokens this process holds; a deployed role has its own and no other. */
export interface KeysTokens {
  /** KEYS_SERVICE_TOKEN: whoever holds it can open a session as anyone. */
  signIn?: string;
  /** KEYS_ADMIN_TOKEN: issues partner API keys, opens data keys, signs nothing. */
  admin?: string;
  /** KEYS_DATA_TOKEN: opens the data keys of user records and nothing else. */
  data?: string;
}

/**
 * Every private-key operation over gRPC to the keys service
 * (services/rust/keys, tropis.keys.internal.v1.KeysService). This process
 * then holds no private key: a compromised backend can use them while it is
 * compromised, and cannot take them away.
 *
 * Every call carries `x-service-token`, and the service answers each token
 * only the methods of its role (KeysTokens). Neither is the SERVICE_TOKEN
 * that internal callers share.
 *
 * Errors: a refused signature is the AppError of its reason, and an RPC
 * failure that of its ErrorInfo reason (a refused token BAD_GATEWAY), else SERVICE_UNAVAILABLE /
 * GATEWAY_TIMEOUT / BAD_GATEWAY. A raw ConnectError never escapes, so it
 * never reaches a caller as INTERNAL.
 */
export class NativeKeysAdapter {
  readonly tokens: TokenSignerPort;
  readonly hmac: KeyedHmacPort;
  readonly signatures: RequestSignaturesPort;
  readonly dataKeys: DataKeysPort;
  readonly userDataKeys: DataKeysPort;

  /** @param mtlsDir MTLS_DIR: shown to a service at an https:// address. */
  constructor(
    baseUrl: string,
    tokens: KeysTokens,
    mtlsDir?: string,
    transport?: Transport,
  ) {
    // Either may check a partner's signature, which is also the health probe.
    const any = tokens.signIn || tokens.admin;
    if (!any && !tokens.data) {
      throw new Error(
        'KEYS_ADAPTER=native requires KEYS_SERVICE_TOKEN (public role), KEYS_ADMIN_TOKEN (admin role) or KEYS_DATA_TOKEN (roles that read users): the keys service answers only callers that send one',
      );
    }
    const client: Client<typeof KeysService> = createClient(
      KeysService,
      transport ??
        createGrpcTransport({
          baseUrl,
          nodeOptions: mutualTlsFor(baseUrl, mtlsDir),
        }),
    );
    // Without its token a method is refused by the service.
    const as = (token = '') => ({
      timeoutMs: CALL_TIMEOUT_MS,
      headers: { [HEADERS.SERVICE_TOKEN]: token },
    });
    const signIn = as(tokens.signIn);
    const admin = as(tokens.admin);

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
            signIn,
          ),
        );
        return token;
      },
    };

    this.hmac = {
      tag: async (purpose, data) => {
        const { tag } = await call(() =>
          client.tagHmac({ purpose: PURPOSES[purpose], data }, signIn),
        );
        return tag;
      },
      verify: async (purpose, data, tag) => {
        const { valid } = await call(() =>
          client.verifyHmac({ purpose: PURPOSES[purpose], data, tag }, signIn),
        );
        return valid;
      },
    };

    const dataKeysAs = (role: typeof admin): DataKeysPort => ({
      create: async (owner) => {
        const { key, wrappedKey } = await call(() =>
          client.createDataKey(owner, role),
        );
        return { cipher: new DataCipher(owner, key), wrapped: wrappedKey };
      },
      open: async (owner, wrapped) => {
        const { key, rewrappedKey } = await call(() =>
          client.openDataKey({ ...owner, wrappedKey: wrapped }, role),
        );
        if (key.length === 0) return null;
        return {
          cipher: new DataCipher(owner, key),
          ...(rewrappedKey && { rewrapped: rewrappedKey }),
        };
      },
    });
    this.dataKeys = dataKeysAs(admin);
    this.userDataKeys = dataKeysAs(as(tokens.data));

    this.signatures = {
      issueSecret: async (tenantId, keyId) => {
        const { secret, sealedSecret } = await call(() =>
          client.issueApiKeySecret({ tenantId, keyId }, admin),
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
            as(any),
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
          client.verifySignature(
            {},
            { ...as(any), timeoutMs: HEALTH_TIMEOUT_MS },
          ),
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
  // It refused this process, not the person signing in, who can do nothing
  // about a wrong token of ours.
  if (reason === 'FORBIDDEN')
    return new AppError('BAD_GATEWAY', { cause: err });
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
