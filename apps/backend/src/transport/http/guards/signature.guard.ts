import {
  Injectable,
  CanActivate,
  ExecutionContext,
  Inject,
} from '@nestjs/common';
import type { Request } from 'express';
import { ERROR_CODES, type ErrorCode } from '@tropis/contracts-errors';
import { AppError } from '../../../kernel/errors/app-error';
import type { TenantId } from '../../../kernel/keyspace';
import {
  DEDUP,
  type DedupPort,
} from '../../../infrastructure/dedup/dedup.port';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { usageMetrics } from '../../../kernel/observability/usage-metrics';
import {
  RATE_LIMIT,
  type RateLimitPort,
} from '../../../infrastructure/ratelimit/ratelimit.port';
import { API_KEY_QUOTA_KEY, tenantQuota } from '../../pipeline/quotas';
import { RateLimitGate } from '../../pipeline/rate-limit';
import {
  API_KEY_DIRECTORY,
  apiKeyStatus,
  type ApiKeyDirectory,
  type ApiKeyRecord,
  type ApiKeyScope,
} from '../../../kernel/auth/api-key-directory.port';
import {
  REQUEST_SIGNATURES,
  type RequestSignaturesPort,
} from '../../../infrastructure/crypto/request-signatures.port';
import {
  TENANT_DIRECTORY,
  assertTenantActive,
  type TenantDirectory,
} from '../../../kernel/tenant/tenant-directory.port';
import { isAppError } from '../../../kernel/errors/app-error';
import {
  TENANT_HEADER,
  TENANT_QUERY_PARAM,
  type TenantResolvedRequest,
} from '../../../kernel/tenant/tenant.middleware';
import {
  NONCE_TTL_SECONDS,
  SIGNATURE_MAX_SKEW_SECONDS,
  REQUIRED_SCOPE_KEY,
  SIGNATURE_NONCE_KEY,
} from './signature.constants';

// The canonical-string builder lives with the crypto capability; re-exported
// here because the SDK and keys-service test vectors cite this file.
export {
  buildCanonicalString,
  computeSignature,
} from '../../../infrastructure/crypto/signature.canonical';

/** The route's template, never the raw path: it is a metric label. */
const routeOf = (request: Request): string =>
  (request.route as { path?: string } | undefined)?.path ?? 'unknown';

/**
 * Validates HMAC-signed server-to-server requests (docs/api-conventions.md).
 * Applied per-route via @RequireSignature().
 *
 * Checks, in order (all failures are 401 with a stable error code):
 *   1. all four headers present               → SIGNATURE_INVALID
 *   2. timestamp within ±300 s                → SIGNATURE_EXPIRED
 *   3. key id known                           → API_KEY_UNKNOWN
 *   4. constant-time signature compare        → SIGNATURE_INVALID
 *      (where the seal key is: this process or the keys service)
 *   5. key neither revoked nor expired        → API_KEY_INACTIVE
 *   6. key holds the route's scope (403)      → FORBIDDEN
 *   7. a tenant hint, if sent, names the key's
 *      tenant (403)                           → TENANT_MISMATCH
 *   8. the key's tenant is registered and
 *      active (404 / 403)                     → TENANT_NOT_FOUND / TENANT_INACTIVE
 *   9. nonce never seen (dedup claim)         → NONCE_REUSED
 *
 *  10. within the key's quota and its tenant's
 *      (429 with Retry-After)                 → RATE_LIMITED
 *
 * The request then runs in the tenant the API key is bound to; an unsigned
 * header can never choose it.
 *
 * Requires the raw request bytes: roles/shared/http.surface.ts configures
 * express.json() with a
 * `verify` callback that stores the untouched body buffer on `req.rawBody`.
 */
@Injectable()
export class SignatureGuard implements CanActivate {
  private readonly quotaGate: RateLimitGate;
  private readonly defaultQuota: number;
  private readonly tenantHit: ReturnType<typeof tenantQuota>;

  constructor(
    @Inject(API_KEY_DIRECTORY) private readonly keys: ApiKeyDirectory,
    @Inject(REQUEST_SIGNATURES)
    private readonly signatures: RequestSignaturesPort,
    @Inject(DEDUP) private readonly dedup: DedupPort,
    @Inject(TENANT_DIRECTORY)
    private readonly tenants: Pick<TenantDirectory, 'find'>,
    private readonly reflector: Reflector,
    @Inject(RATE_LIMIT) rateLimit: RateLimitPort,
    config: ConfigService,
  ) {
    this.quotaGate = new RateLimitGate(rateLimit, 'http');
    this.defaultQuota = config.getOrThrow<number>('RATE_LIMIT_API_KEY');
    this.tenantHit = tenantQuota(config);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<Request & TenantResolvedRequest & { rawBody?: Buffer }>();

    const keyId = this.header(request, 'x-api-key');
    const timestamp = this.header(request, 'x-timestamp');
    const nonce = this.header(request, 'x-nonce');
    const signature = this.header(request, 'x-signature');

    if (!keyId || !timestamp || !nonce || !signature) {
      throw this.unauthorized(
        ERROR_CODES.SIGNATURE_INVALID,
        'Missing signing headers (X-Api-Key, X-Timestamp, X-Nonce, X-Signature)',
      );
    }

    // 2. Timestamp window — rejects replays outside ±300 s even if the dedup
    //    store has already expired the nonce.
    //    Digits only, as the keys service reads it: Number() also takes 1.7e9.
    const ts = /^\d+$/.test(timestamp) ? Number(timestamp) : NaN;
    const nowSecs = Math.floor(Date.now() / 1000);
    if (!(Math.abs(nowSecs - ts) <= SIGNATURE_MAX_SKEW_SECONDS)) {
      throw this.unauthorized(
        ERROR_CODES.SIGNATURE_EXPIRED,
        `X-Timestamp outside the ±${SIGNATURE_MAX_SKEW_SECONDS}s window`,
      );
    }

    // 3 and 4. Key lookup and signature, over the raw bytes. Verified
    //    BEFORE the nonce is consumed, so a bad-signature request can't burn
    //    a legitimate nonce (which would fail the real caller's retry).
    const key = await this.keys.find(keyId);
    if (!key) {
      throw this.unauthorized(ERROR_CODES.API_KEY_UNKNOWN, 'Unknown API key');
    }
    // Only a body somebody parsed has its raw bytes. Any other would be checked
    // as an empty one, and reach the handler with nobody having signed it.
    if (!request.rawBody && hasBody(request)) {
      throw this.unauthorized(
        ERROR_CODES.SIGNATURE_INVALID,
        'The body cannot be checked: send it as application/json',
      );
    }
    await this.signatures.verify(
      {
        method: request.method,
        path: request.originalUrl ?? request.url,
        timestamp,
        nonce,
        body: request.rawBody ?? Buffer.alloc(0),
        keyId,
      },
      signature,
      key,
    );
    const { tenantId } = key;

    // 5. Only the holder of the secret learns that the key was stopped; it
    //    says what to fix, where "unknown" would send them looking for a typo.
    const status = apiKeyStatus(key);
    if (status !== 'active') {
      throw this.unauthorized(
        ERROR_CODES.API_KEY_INACTIVE,
        `The API key is ${status}`,
      );
    }

    // 6. Scope. A signed route without one is a mistake in the code, and
    //    answers nobody.
    const scope = this.reflector.getAllAndOverride<ApiKeyScope | undefined>(
      REQUIRED_SCOPE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!scope || !key.scopes.includes(scope)) {
      throw new AppError('FORBIDDEN', {
        detail: `The API key lacks the scope ${scope}`,
      });
    }

    // 7. Tenant — the key's, never the unsigned hint's.
    const hint = this.tenantHint(request);
    if (hint !== undefined && hint !== tenantId) {
      throw new AppError('TENANT_MISMATCH', {
        detail: 'The API key is bound to a different tenant',
      });
    }

    // 8. Tenant status — a suspended tenant's keys stop working.
    assertTenantActive(await this.findTenant(tenantId));

    // 9. Nonce dedup — atomic claim, only after the signature is proven
    //    valid. A second VALID request with the same nonce inside the window
    //    fails (replay protection); invalid requests never reach here.
    const fresh = await this.dedup.claim(
      SIGNATURE_NONCE_KEY.global(keyId, nonce),
      NONCE_TTL_SECONDS,
    );
    if (!fresh) {
      throw this.unauthorized(ERROR_CODES.NONCE_REUSED, 'Nonce already used');
    }

    // 10. After the nonce: a captured request sent again and again must not
    //     use up the partner's quota.
    await this.checkQuota(key, routeOf(request));

    void this.keys.recordUse(key);
    request.tenantId = tenantId;
    request.tenantError = undefined;
    return true;
  }

  private async checkQuota(key: ApiKeyRecord, route: string): Promise<void> {
    const { id, tenantId } = key;
    try {
      await this.quotaGate.check(
        [
          {
            key: API_KEY_QUOTA_KEY.forTenant(tenantId, id),
            limit: key.requestsPerMinute ?? this.defaultQuota,
            windowSeconds: 60,
          },
        ],
        { 'api_key.id': id, 'tenant.id': tenantId },
        this.tenantHit(tenantId),
      );
    } catch (err) {
      usageMetrics.apiClientRequest(id, route, 'limited');
      usageMetrics.tenantRequest(tenantId, 'http', 'limited');
      throw err;
    }
    usageMetrics.apiClientRequest(id, route, 'allowed');
    usageMetrics.tenantRequest(tenantId, 'http', 'allowed');
  }

  private async findTenant(id: TenantId) {
    try {
      return await this.tenants.find(id);
    } catch (err) {
      if (isAppError(err)) throw err;
      throw new AppError('SERVICE_UNAVAILABLE', { cause: err });
    }
  }

  private tenantHint(request: Request): string | undefined {
    const header = this.header(request, TENANT_HEADER);
    if (header) return header;
    const query = (request.query as Record<string, unknown> | undefined)?.[
      TENANT_QUERY_PARAM
    ];
    return typeof query === 'string' && query ? query : undefined;
  }

  private header(request: Request, name: string): string | undefined {
    const value = request.headers[name];
    return Array.isArray(value) ? value[0] : value;
  }

  private unauthorized(code: ErrorCode, detail: string): AppError {
    return new AppError(code, { detail });
  }
}

/** Whether the request came with a body, as HTTP/1.1 announces one. */
function hasBody({ headers }: Request): boolean {
  return (
    headers['transfer-encoding'] !== undefined ||
    Number(headers['content-length'] ?? 0) > 0
  );
}
