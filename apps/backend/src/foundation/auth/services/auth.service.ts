import { Injectable, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID, createHash } from 'crypto';
import { AppError } from '../../../kernel/errors';
import { toTenantId, type TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import {
  TENANT_DIRECTORY,
  assertTenantActive,
  type TenantDirectory,
} from '../../../kernel/tenant/tenant-directory.port';
import { KV, type KvPort } from '../../../infrastructure/kv/kv.port';
import { durationSeconds } from '../../../config/duration';
import {
  KEYED_HMAC,
  type KeyedHmacPort,
} from '../../../infrastructure/crypto/keyed-hmac.port';
import {
  TOKEN_SIGNER,
  type TokenSignerPort,
} from '../../../infrastructure/crypto/token.port';
import {
  MEMBER_DIRECTORY,
  type MemberAccount,
  type MemberDirectory,
} from '../../../kernel/auth/member-directory.port';
import { CredentialsService } from '../../identity/services/credentials.service';
import { LoginDto } from '../dto/login.dto';
import {
  REFRESH_TOKEN_KEY,
  REFRESH_TOKEN_TTL_SECONDS,
  TOKEN_REVOKED_KEY,
} from '../constants/auth.constants';
import { LoginLockoutService } from './login-lockout.service';

interface RefreshTokenClaims {
  tenantId: TenantId;
  userId: string;
  tokenId: string;
}

/** What the store keeps per live refresh token: the token version it was issued under. */
interface RefreshTokenRecord {
  tv: number;
}

function storedVersion(value: unknown): number {
  const tv = (value as Partial<RefreshTokenRecord> | null)?.tv;
  return typeof tv === 'number' ? tv : 0;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

@Injectable()
export class AuthService {
  private readonly logger = createLogger('auth');

  private readonly accessTtlSeconds: number;

  constructor(
    @Inject(MEMBER_DIRECTORY) private readonly members: MemberDirectory,
    @Inject(TOKEN_SIGNER) private readonly tokens: TokenSignerPort,
    @Inject(KEYED_HMAC) private readonly hmac: KeyedHmacPort,
    config: ConfigService,
    @Inject(KV) private readonly kv: KvPort,
    private readonly lockout: LoginLockoutService,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
    private readonly credentials: CredentialsService,
  ) {
    this.accessTtlSeconds = durationSeconds(
      config.getOrThrow<string>('JWT_EXPIRES_IN'),
    );
  }

  /** The stored key holds a HASH of the tokenId, so a store read can't yield
   *  a usable refresh token (the client holds the raw tokenId + signature). */
  private refreshKey({ tenantId, userId, tokenId }: RefreshTokenClaims) {
    const h = createHash('sha256').update(tokenId).digest('hex');
    return REFRESH_TOKEN_KEY.forTenant(tenantId, userId, h);
  }

  /** What the refresh token's HMAC covers: tenant, user and token id, so none can be swapped. */
  private refreshPayload({ tenantId, userId, tokenId }: RefreshTokenClaims) {
    return `${tenantId}\n${userId}\n${tokenId}`;
  }

  /** Password login: an access + refresh token pair. */
  async login(
    tenantId: TenantId,
    dto: LoginDto,
    ip = 'unknown',
  ): Promise<AuthTokens> {
    return this.issueTokenPair(await this.authenticate(tenantId, dto, ip));
  }

  /** Password login for transports that hand out an access token only. */
  async loginAccessOnly(
    tenantId: TenantId,
    dto: LoginDto,
    ip = 'unknown',
  ): Promise<string> {
    return this.signAccessToken(await this.authenticate(tenantId, dto, ip));
  }

  /** Throws TENANT_NOT_FOUND or TENANT_INACTIVE unless the tenant is active. */
  async assertTenantActive(tenantId: TenantId): Promise<void> {
    assertTenantActive(await this.tenants.find(tenantId));
  }

  /**
   * The one credential check every login transport goes through: the tenant
   * must be active, then lockout (before any password work), then the
   * password, then the account status. Status is checked after the password so a wrong password and an
   * inactive account are indistinguishable to a guesser. An unregistered or
   * suspended tenant answers AUTH_INVALID_CREDENTIALS too, so an anonymous
   * caller cannot tell which tenant ids exist.
   */
  private async authenticate(
    tenantId: TenantId,
    dto: LoginDto,
    ip: string,
  ): Promise<MemberAccount> {
    if (!dto.email || !dto.password) {
      throw new AppError('AUTH_INVALID_CREDENTIALS');
    }
    const tenant = await this.tenants.find(tenantId);
    if (!tenant || tenant.status !== 'active') {
      // The same password work as a real attempt, here and for an unknown
      // email below, so the response time tells neither apart either.
      await this.credentials.verifyPassword(tenantId, null, dto.password);
      throw new AppError('AUTH_INVALID_CREDENTIALS');
    }
    await this.lockout.assertNotLocked(tenantId, dto.email, ip);

    const user = await this.members.findAccountByEmail(tenantId, dto.email);
    const valid = await this.credentials.verifyPassword(
      tenantId,
      user?.id ?? null,
      dto.password,
    );
    if (!user || !valid) {
      await this.lockout.recordFailure(tenantId, dto.email, ip);
      throw new AppError('AUTH_INVALID_CREDENTIALS');
    }
    if (user.status !== 'active') {
      throw new AppError('AUTH_ACCOUNT_INACTIVE');
    }

    await this.lockout.reset(tenantId, dto.email, ip);
    this.members
      .recordLogin(tenantId, user.id)
      .catch((err: unknown) =>
        this.logger.warn(
          'record-login-failed',
          'Recording the login failed',
          { 'user.id': user.id },
          err,
        ),
      );
    return user;
  }

  /** Issue a fresh access + refresh token pair (used after OAuth and on token refresh). */
  async issueTokenPair(user: MemberAccount): Promise<AuthTokens> {
    const accessToken = await this.signAccessToken(user);
    const refreshToken = await this.createRefreshToken(user);
    return { accessToken, refreshToken };
  }

  /**
   * Blacklist the current access token (when the caller still holds a valid
   * one) and delete the refresh token. jti + exp come from the verified JWT.
   */
  async logout(
    jti: string | undefined,
    exp: number | undefined,
    refreshToken?: string,
  ): Promise<void> {
    // Whole seconds, rounded up so the revocation never ends before the token.
    const ttlSeconds =
      exp === undefined ? 0 : Math.ceil((exp * 1000 - Date.now()) / 1000);
    if (jti && ttlSeconds > 0) {
      await this.kv.set(TOKEN_REVOKED_KEY.global(jti), true, { ttlSeconds });
    }

    if (refreshToken) {
      const parsed = await this.decodeRefreshToken(refreshToken);
      if (parsed) await this.kv.del(this.refreshKey(parsed));
    }
  }

  /**
   * The tenant and user a refresh token names, when its signature is ours;
   * no store lookup, so a rotated or revoked token still names its owner.
   */
  async refreshTokenOwner(
    refreshToken: string | undefined,
  ): Promise<{ tenantId: TenantId; userId: string } | null> {
    if (!refreshToken) return null;
    const parsed = await this.decodeRefreshToken(refreshToken);
    return parsed ? { tenantId: parsed.tenantId, userId: parsed.userId } : null;
  }

  /** Returns true when the access token's jti has been revoked. */
  async isBlacklisted(jti: string): Promise<boolean> {
    return this.kv.exists(TOKEN_REVOKED_KEY.global(jti));
  }

  /**
   * Validates a refresh token, deletes it (rotation) and returns a new pair,
   * in the refresh token's own tenant. An account that is no longer active,
   * or whose token version moved on since the token was issued, gets
   * nothing, so a suspension or a credential change ends the refresh chain.
   */
  async refresh(refreshToken: string): Promise<AuthTokens> {
    const parsed = await this.decodeRefreshToken(refreshToken);
    if (!parsed) throw new AppError('AUTH_TOKEN_INVALID');
    await this.assertTenantActive(parsed.tenantId);

    const key = this.refreshKey(parsed);
    const record = await this.kv.get<RefreshTokenRecord | true>(key);
    if (!record) throw new AppError('AUTH_TOKEN_REVOKED');

    const user = await this.members.findAccountById(
      parsed.tenantId,
      parsed.userId,
    );
    const refused = !user
      ? 'AUTH_TOKEN_INVALID'
      : // A password, email, role or status change since this token was
        // issued ended its session.
        storedVersion(record) !== user.tokenVersion
        ? 'AUTH_TOKEN_REVOKED'
        : user.status !== 'active'
          ? 'AUTH_ACCOUNT_INACTIVE'
          : undefined;
    if (!user || refused) {
      await this.kv.del(key);
      throw new AppError(refused ?? 'AUTH_TOKEN_INVALID');
    }

    // The new pair exists before the old token is spent, so a store or a
    // keys service that fails on the way costs a retry, not the session.
    // del() reports whether it existed: of two concurrent refreshes one wins.
    const next = await this.issueTokenPair(user);
    if (!(await this.kv.del(key))) {
      const unused = await this.decodeRefreshToken(next.refreshToken);
      if (unused) await this.kv.del(this.refreshKey(unused));
      throw new AppError('AUTH_TOKEN_REVOKED');
    }
    return next;
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  /**
   * No roles in the token: they are read from the member record on every
   * call, and a copy here would only be out of date (AuthService.GetCurrentUser
   * tells a client its roles).
   */
  private signAccessToken(user: MemberAccount): Promise<string> {
    const claims = {
      sub: user.id,
      email: user.email,
      tenantId: tenantOf(user),
      jti: randomUUID(),
      tv: user.tokenVersion,
    };
    return this.tokens.sign(claims, this.accessTtlSeconds);
  }

  private async createRefreshToken(user: MemberAccount): Promise<string> {
    const claims: RefreshTokenClaims = {
      tenantId: tenantOf(user),
      userId: user.id,
      tokenId: randomUUID(),
    };
    const record: RefreshTokenRecord = { tv: user.tokenVersion };
    await this.kv.set(this.refreshKey(claims), record, {
      ttlSeconds: REFRESH_TOKEN_TTL_SECONDS,
    });
    const sig = await this.hmac.tag(
      'refresh-token',
      this.refreshPayload(claims),
    );
    return Buffer.from(JSON.stringify({ ...claims, sig })).toString(
      'base64url',
    );
  }

  /**
   * What a refresh token names, or null for one we did not sign. Rejects when
   * the signature could not be checked: an outage of the keys service must not
   * read as a forged token, which would end the session.
   */
  private async decodeRefreshToken(
    token: string,
  ): Promise<RefreshTokenClaims | null> {
    const parsed = parseRefreshToken(token);
    if (!parsed) return null;
    // A tampered or forged structure is rejected before any store lookup.
    const genuine = await this.hmac.verify(
      'refresh-token',
      this.refreshPayload(parsed.claims),
      parsed.sig,
    );
    return genuine ? parsed.claims : null;
  }
}

function parseRefreshToken(
  token: string,
): { claims: RefreshTokenClaims; sig: string } | null {
  try {
    const raw = Buffer.from(token, 'base64url').toString('utf8');
    const { tenantId, userId, tokenId, sig } = JSON.parse(raw) as Record<
      string,
      unknown
    >;
    if (
      typeof tenantId !== 'string' ||
      typeof userId !== 'string' ||
      typeof tokenId !== 'string' ||
      typeof sig !== 'string'
    ) {
      return null;
    }
    return { claims: { tenantId: toTenantId(tenantId), userId, tokenId }, sig };
  } catch {
    return null;
  }
}

function tenantOf(user: MemberAccount): TenantId {
  return toTenantId(user.tenantId);
}
