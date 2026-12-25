import { Injectable, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID, createHash } from 'crypto';
import { describeAudit } from '../../../common/audit/audit-details';
import { AuditLogService } from '../../../common/audit/audit-log.service';
import { AUDIT_OUTCOME } from '../../../common/audit/audit.constants';
import { AppError } from '../../../kernel/errors';
import { toTenantId, type TenantId } from '../../../kernel/keyspace';
import { createLogger } from '../../../kernel/observability/logger';
import { hashEmail } from '../../../kernel/observability/redaction';
import { getRequestId } from '../../../transport/http/middleware/correlation-id.middleware';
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
  TOKEN_KEYS,
  TOKEN_SIGNER,
  type TokenClaims,
  type TokenKeysPort,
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
  REFRESH_FAMILY_ENDED_KEY,
  REFRESH_REUSE_GRACE_SECONDS,
  REFRESH_SPENT_KEY,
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

/**
 * What the store keeps per live refresh token. A sign-in starts a family; every
 * token a refresh makes belongs to it and keeps its start, so a session has one
 * end however often it is renewed.
 */
interface RefreshTokenRecord {
  /** The token version it was issued under. */
  tv: number;
  family: string;
  /** When the family signed in (epoch ms). */
  since: number;
}

/** What is left of a refresh token that was traded for a new one. */
interface SpentRefreshToken extends RefreshTokenRecord {
  /** When it was traded (epoch ms). */
  at: number;
}

/**
 * Tokens issued before families existed are stored without one: theirs starts
 * now, under a name every pod and every retry derives alike.
 */
function readRecord(
  value: Partial<RefreshTokenRecord> | true,
  tokenHash: string,
): RefreshTokenRecord {
  const { tv, family, since } = value === true ? {} : value;
  return {
    tv: typeof tv === 'number' ? tv : 0,
    family: family ?? tokenHash,
    since: since ?? Date.now(),
  };
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

@Injectable()
export class AuthService {
  private readonly logger = createLogger('auth');

  private readonly accessTtlSeconds: number;
  /** However often it is renewed, a session ends this long after sign-in. */
  private readonly sessionMaxSeconds: number;

  constructor(
    @Inject(MEMBER_DIRECTORY) private readonly members: MemberDirectory,
    @Inject(TOKEN_SIGNER) private readonly tokens: TokenSignerPort,
    @Inject(TOKEN_KEYS) private readonly tokenKeys: TokenKeysPort,
    @Inject(KEYED_HMAC) private readonly hmac: KeyedHmacPort,
    config: ConfigService,
    @Inject(KV) private readonly kv: KvPort,
    private readonly lockout: LoginLockoutService,
    @Inject(TENANT_DIRECTORY) private readonly tenants: TenantDirectory,
    private readonly credentials: CredentialsService,
    private readonly auditLog: AuditLogService,
  ) {
    this.accessTtlSeconds = durationSeconds(
      config.getOrThrow<string>('JWT_EXPIRES_IN'),
    );
    this.sessionMaxSeconds = durationSeconds(
      config.getOrThrow<string>('SESSION_MAX_AGE'),
    );
  }

  /** The stored key holds a HASH of the tokenId, so a store read can't yield
   *  a usable refresh token (the client holds the raw tokenId + signature). */
  private refreshKey({ tenantId, userId, tokenId }: RefreshTokenClaims) {
    return REFRESH_TOKEN_KEY.forTenant(tenantId, userId, hashOf(tokenId));
  }

  private spentKey({ tenantId, userId, tokenId }: RefreshTokenClaims) {
    return REFRESH_SPENT_KEY.forTenant(tenantId, userId, hashOf(tokenId));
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
   * The one credential check every login transport goes through: lockout, the
   * password, then the account status. Status is checked after the password so
   * a wrong password and an inactive account are indistinguishable to a
   * guesser. An unregistered or suspended tenant goes through the same steps
   * as a wrong password, so neither the answer, the time it takes nor the
   * lockout tells an anonymous caller which tenant ids exist.
   */
  private async authenticate(
    tenantId: TenantId,
    dto: LoginDto,
    ip: string,
  ): Promise<MemberAccount> {
    if (!dto.email || !dto.password) {
      throw new AppError('AUTH_INVALID_CREDENTIALS');
    }
    // Until it is known who this is, the audit entry says who was tried.
    describeAudit({ target: hashEmail(dto.email) });
    const tenant = await this.tenants.find(tenantId);

    let user: MemberAccount | null = null;
    const valid = await this.lockout.attempt(
      tenantId,
      dto.email,
      ip,
      async () => {
        if (tenant?.status === 'active') {
          user = await this.members.findAccountByEmail(tenantId, dto.email);
        }
        // Without an account too: the same password work as a real attempt.
        const right = await this.credentials.verifyPassword(
          tenantId,
          user?.id ?? null,
          dto.password,
        );
        return right && user !== null;
      },
    );
    const account = user as MemberAccount | null;
    if (!valid || !account) throw new AppError('AUTH_INVALID_CREDENTIALS');
    if (account.status !== 'active') {
      throw new AppError('AUTH_ACCOUNT_INACTIVE');
    }

    describeAudit({ actorUserId: account.id, target: account.id });
    this.members
      .recordLogin(tenantId, account.id)
      .catch((err: unknown) =>
        this.logger.warn(
          'record-login-failed',
          'Recording the login failed',
          { 'user.id': account.id },
          err,
        ),
      );
    return account;
  }

  /** A signed-in user's first token pair: it starts a new session. */
  async issueTokenPair(user: MemberAccount): Promise<AuthTokens> {
    return this.tokenPair(user, { family: randomUUID(), since: Date.now() });
  }

  private async tokenPair(
    user: MemberAccount,
    session: Pick<RefreshTokenRecord, 'family' | 'since'>,
  ): Promise<AuthTokens> {
    const accessToken = await this.signAccessToken(user);
    const refreshToken = await this.createRefreshToken(user, session);
    return { accessToken, refreshToken };
  }

  /**
   * Revokes the access token and ends the session of the refresh token, with
   * every refresh token made from it. The access token's signature is enough
   * to revoke it: whether its user can be looked up right now does not matter.
   * Rejects when either could not be done.
   */
  async logout(
    accessToken: string | undefined,
    refreshToken?: string,
  ): Promise<void> {
    if (accessToken) await this.revokeAccessToken(accessToken);
    if (!refreshToken) return;
    const parsed = await this.decodeRefreshToken(refreshToken);
    if (!parsed) return;
    const stored =
      (await this.kv.get<RefreshTokenRecord | true>(this.refreshKey(parsed))) ??
      (await this.kv.get<SpentRefreshToken>(this.spentKey(parsed)));
    if (!stored) return;
    // The family first: a refresh running beside this one then finds it ended.
    await this.endFamily(parsed, readRecord(stored, hashOf(parsed.tokenId)));
    await this.kv.del(this.refreshKey(parsed));
  }

  private async revokeAccessToken(token: string): Promise<void> {
    let claims: TokenClaims;
    try {
      claims = await this.tokenKeys.verify(token);
    } catch {
      return; // expired, or not ours: nobody can use it
    }
    const { jti, exp } = claims;
    if (typeof jti !== 'string' || typeof exp !== 'number') return;
    // Whole seconds, rounded up so the revocation never ends before the token.
    const ttlSeconds = Math.ceil((exp * 1000 - Date.now()) / 1000);
    if (ttlSeconds <= 0) return;
    await this.kv.set(TOKEN_REVOKED_KEY.global(jti), true, { ttlSeconds });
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
   * Trades a refresh token for a new pair, in the token's own tenant, and
   * marks it spent. An account that is no longer active, or whose token
   * version moved on since the token was issued, gets nothing, so a suspension
   * or a credential change ends the refresh chain; so does the session's
   * greatest age (SESSION_MAX_AGE).
   *
   * A spent token that comes back within REFRESH_REUSE_GRACE_SECONDS is
   * answered with a pair of its own: a second tab, or a client whose answer was
   * lost. Later than that, somebody holds a copy; which of the two is the owner
   * cannot be told, so the session ends for both.
   */
  async refresh(refreshToken: string): Promise<AuthTokens> {
    const parsed = await this.decodeRefreshToken(refreshToken);
    if (!parsed) throw new AppError('AUTH_TOKEN_INVALID');
    await this.assertTenantActive(parsed.tenantId);

    const key = this.refreshKey(parsed);
    const live = await this.kv.get<RefreshTokenRecord | true>(key);
    const spent = live
      ? undefined
      : await this.kv.get<SpentRefreshToken>(this.spentKey(parsed));
    const stored = live ?? spent;
    if (!stored) throw new AppError('AUTH_TOKEN_REVOKED');
    const record = readRecord(stored, hashOf(parsed.tokenId));

    if (await this.familyEnded(parsed, record)) {
      await this.kv.del(key);
      throw new AppError('AUTH_TOKEN_REVOKED');
    }
    if (spent && Date.now() - spent.at > REFRESH_REUSE_GRACE_SECONDS * 1000) {
      await this.endCopiedSession(parsed, record);
      throw new AppError('AUTH_TOKEN_REVOKED');
    }

    const user = await this.members.findAccountById(
      parsed.tenantId,
      parsed.userId,
    );
    const refused = !user
      ? 'AUTH_TOKEN_INVALID'
      : // A password, email, role or status change since this token was
        // issued ended its session, and so does its age.
        record.tv !== user.tokenVersion || this.secondsLeft(record) <= 0
        ? 'AUTH_TOKEN_REVOKED'
        : user.status !== 'active'
          ? 'AUTH_ACCOUNT_INACTIVE'
          : undefined;
    if (!user || refused) {
      await this.kv.del(key);
      throw new AppError(refused ?? 'AUTH_TOKEN_INVALID');
    }

    // The new pair exists before the old token is spent, and it is marked
    // spent before it is gone, so a store or a keys service that fails on the
    // way costs a retry, not the session.
    const next = await this.tokenPair(user, record);
    if (live) {
      const mark: SpentRefreshToken = { ...record, at: Date.now() };
      await this.kv.set(this.spentKey(parsed), mark, {
        ttlSeconds: REFRESH_TOKEN_TTL_SECONDS,
      });
      await this.kv.del(key);
    }
    // A sign-out that ran beside this refresh wins.
    if (await this.familyEnded(parsed, record)) {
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

  /** Until the session reaches its greatest age. */
  private secondsLeft({ since }: RefreshTokenRecord): number {
    return Math.ceil(
      (since + this.sessionMaxSeconds * 1000 - Date.now()) / 1000,
    );
  }

  private familyEnded(
    { tenantId }: RefreshTokenClaims,
    { family }: RefreshTokenRecord,
  ): Promise<boolean> {
    return this.kv.exists(REFRESH_FAMILY_ENDED_KEY.forTenant(tenantId, family));
  }

  /** No refresh token of the family is answered from here on. */
  private async endFamily(
    { tenantId }: RefreshTokenClaims,
    record: RefreshTokenRecord,
  ): Promise<void> {
    // As long as a token of it, or the mark of a spent one, may be stored.
    await this.kv.set(
      REFRESH_FAMILY_ENDED_KEY.forTenant(tenantId, record.family),
      true,
      { ttlSeconds: REFRESH_TOKEN_TTL_SECONDS },
    );
  }

  private async endCopiedSession(
    claims: RefreshTokenClaims,
    record: RefreshTokenRecord,
  ): Promise<void> {
    const { tenantId, userId } = claims;
    await this.endFamily(claims, record);
    this.logger.warn(
      'refresh-token-reused',
      'A spent refresh token came back; its session is ended',
      { tenantId, 'user.id': userId, 'session.id': record.family },
    );
    this.auditLog.record({
      action: 'auth.refresh_reuse',
      // Whoever presented it may be the owner or the thief.
      actorUserId: '',
      tenantId,
      resource: `session/${record.family}`,
      target: userId,
      transport: 'http',
      outcome: AUDIT_OUTCOME.ERROR,
      error: 'AUTH_TOKEN_REVOKED',
      traceId: getRequestId(),
      timestamp: new Date(),
    });
  }

  private async createRefreshToken(
    user: MemberAccount,
    { family, since }: Pick<RefreshTokenRecord, 'family' | 'since'>,
  ): Promise<string> {
    const claims: RefreshTokenClaims = {
      tenantId: tenantOf(user),
      userId: user.id,
      tokenId: randomUUID(),
    };
    const record: RefreshTokenRecord = { tv: user.tokenVersion, family, since };
    await this.kv.set(this.refreshKey(claims), record, {
      ttlSeconds: Math.max(
        1,
        Math.min(REFRESH_TOKEN_TTL_SECONDS, this.secondsLeft(record)),
      ),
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

function hashOf(tokenId: string): string {
  return createHash('sha256').update(tokenId).digest('hex');
}

function tenantOf(user: MemberAccount): TenantId {
  return toTenantId(user.tenantId);
}
