import { Controller, Get, Header, Inject } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  TOKEN_KEYS,
  type PublicTokenKey,
  type TokenKeysPort,
} from '../../../infrastructure/crypto/token.port';
import { JWKS_PATH } from '../../../config/http.constants';
import { Public } from '../../../transport/http/decorators/public.decorator';

/**
 * The public keys access tokens are signed with, for anyone who verifies
 * them outside this backend. Outside the /api prefix, where RFC 8615 puts
 * well-known resources.
 */
@ApiTags('auth')
@Controller()
export class JwksController {
  constructor(@Inject(TOKEN_KEYS) private readonly keys: TokenKeysPort) {}

  /** Cached for 5 minutes: a next key must be listed that long before it signs. */
  @Public()
  @Get(JWKS_PATH)
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Public keys of the access tokens (JWKS)' })
  jwks(): Promise<{ keys: PublicTokenKey[] }> {
    return this.keys.jwks();
  }
}
