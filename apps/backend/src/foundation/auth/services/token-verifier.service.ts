import { Inject, Injectable } from '@nestjs/common';
import { AppError, isAppError } from '../../../kernel/errors';
import { isTenantId, type TenantId } from '../../../kernel/keyspace';
import type {
  Principal,
  TokenVerifier,
} from '../../../kernel/auth/token-verifier.port';
import {
  MEMBER_DIRECTORY,
  type MemberDirectory,
} from '../../../kernel/auth/member-directory.port';
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from '../../../kernel/tenant/tenant-directory.port';
import {
  TOKEN_KEYS,
  type TokenKeysPort,
} from '../../../infrastructure/crypto/token.port';
import { KV, type KvPort } from '../../../infrastructure/kv/kv.port';
import { TOKEN_REVOKED_KEY } from '../constants/auth.constants';

export type MemberLookup = Pick<MemberDirectory, 'findMember'>;
export type TenantLookup = Pick<TenantDirectory, 'find'>;

interface AccessTokenClaims {
  sub?: unknown;
  email?: unknown;
  tenantId?: unknown;
  jti?: unknown;
  exp?: unknown;
  tv?: unknown;
}

const nonEmpty = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0;

/**
 * TokenVerifier over access tokens signed by TOKEN_SIGNER, checked with its
 * public keys (TOKEN_KEYS). The principal's roles come from
 * the member record; the token carries none, so a demotion applies to tokens
 * issued before it; the token's version (`tv`, 0 when absent) must equal the
 * member's tokenVersion, so a password, email, role or status change ends
 * every earlier session; the tenant must still be registered and active. Every
 * store failure fails closed with SERVICE_UNAVAILABLE: an unreachable
 * revocation, membership or tenant store must not let a revoked token, a
 * suspended account or a suspended tenant through.
 */
@Injectable()
export class TokenVerifierService implements TokenVerifier {
  constructor(
    @Inject(TOKEN_KEYS) private readonly keys: TokenKeysPort,
    @Inject(KV) private readonly kv: KvPort,
    @Inject(MEMBER_DIRECTORY) private readonly members: MemberLookup,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantLookup,
  ) {}

  async verify(token: string): Promise<Principal> {
    const claims = await this.decode(token);
    const tenantId: TenantId = claims.tenantId;

    const [revoked, member, tenant] = await this.guardStores(() =>
      Promise.all([
        this.kv.exists(TOKEN_REVOKED_KEY.global(claims.jti)),
        this.members.findMember(tenantId, claims.sub),
        this.tenants.find(tenantId),
      ]),
    );
    if (revoked) throw new AppError('AUTH_TOKEN_REVOKED');
    if (member === null || tenant === null) {
      throw new AppError('AUTH_TOKEN_INVALID');
    }
    if (claims.tokenVersion !== member.tokenVersion) {
      throw new AppError('AUTH_TOKEN_REVOKED');
    }
    if (tenant.status !== 'active') throw new AppError('TENANT_INACTIVE');
    if (member.status !== 'active') {
      throw new AppError('AUTH_ACCOUNT_INACTIVE');
    }

    return {
      userId: claims.sub,
      email: claims.email,
      roles: [...member.roles],
      tenantId,
      jti: claims.jti,
      exp: claims.exp,
    };
  }

  private async decode(
    token: string,
  ): Promise<Omit<Principal, 'roles'> & { sub: string; tokenVersion: number }> {
    let payload: AccessTokenClaims;
    try {
      payload = await this.keys.verify(token);
    } catch {
      throw new AppError('AUTH_TOKEN_INVALID');
    }
    const { sub, email, tenantId, jti, exp, tv } = payload;
    if (
      !nonEmpty(sub) ||
      !nonEmpty(jti) ||
      !isTenantId(tenantId) ||
      typeof exp !== 'number' ||
      (tv !== undefined && !Number.isInteger(tv))
    ) {
      throw new AppError('AUTH_TOKEN_INVALID');
    }
    return {
      sub,
      tokenVersion: (tv as number | undefined) ?? 0,
      userId: sub,
      email: typeof email === 'string' ? email : '',
      tenantId,
      jti,
      exp,
    };
  }

  private async guardStores<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isAppError(err)) throw err;
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'Credentials cannot be verified right now',
        cause: err,
      });
    }
  }
}
