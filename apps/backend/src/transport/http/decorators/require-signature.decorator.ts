import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import type { ApiKeyScope } from '../../../kernel/auth/api-key-directory.port';
import { REQUIRED_SCOPE_KEY } from '../guards/signature.constants';
import { SignatureGuard } from '../guards/signature.guard';

/**
 * Marks a route as requiring HMAC request signing (server-to-server tier),
 * with an API key that holds `scope`.
 *
 * The caller must send the four signing headers described in
 * docs/api-conventions.md (X-Api-Key, X-Timestamp, X-Nonce, X-Signature).
 * Validation is performed by SignatureGuard: ±300 s timestamp window,
 * Redis nonce dedup, constant-time signature compare.
 *
 * The consuming module must provide SignatureGuard and import
 * RequestSignaturesModule and ApiKeysModule.
 */
export function RequireSignature(scope: ApiKeyScope) {
  return applyDecorators(
    SetMetadata(REQUIRED_SCOPE_KEY, scope),
    UseGuards(SignatureGuard),
  );
}
