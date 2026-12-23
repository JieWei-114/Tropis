import { createPublicKey, randomUUID, sign, verify } from 'crypto';
import {
  privateKeyFrom,
  publicKeyOf,
  publicTokenKey,
} from '../../../infrastructure/crypto/adapters/local/ed25519-keys';
import {
  LocalTokenKeys,
  LocalTokenSigner,
} from '../../../infrastructure/crypto/adapters/local/local-tokens.adapter';
import { LocalKeyedHmac } from '../../../infrastructure/crypto/adapters/local/local-keyed-hmac.adapter';
import { AppError } from '../../../kernel/errors';
import type { Principal } from '../../../kernel/auth/token-verifier.port';
import type { TenantId } from '../../../kernel/keyspace';
import { InMemoryKvAdapter } from '../../../infrastructure/kv/__tests__/in-memory-kv.adapter';
import type { TenantRecord } from '../../../kernel/tenant/tenant-directory.port';
import { UserRole, UserStatus } from '../../user/constants/user.enums';
import type { MemberAccess } from '../../../kernel/auth/member-directory.port';
import {
  TokenVerifierService,
  type MemberLookup,
  type TenantLookup,
} from '../services/token-verifier.service';

/** The key tests sign with (RFC 8037's example), and one nothing trusts. */
export const TEST_JWT_KEY = 'nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A';
export const UNTRUSTED_JWT_KEY = Buffer.alloc(32, 7).toString('base64url');
export const TEST_TENANT = 'acme';

export const testTokenSigner = () => new LocalTokenSigner(TEST_JWT_KEY);
export const testTokenKeys = () =>
  new LocalTokenKeys([publicKeyOf(privateKeyFrom(TEST_JWT_KEY))]);
export const testKeyedHmac = () =>
  new LocalKeyedHmac('test-auth-hmac-key-at-least-32-characters');

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * An access token shaped like AuthService issues, with overridable claims.
 * Built by hand rather than by the adapter: synchronous, and able to be
 * wrong in ways the adapter refuses to be.
 */
export function signAccessToken(
  claims: Record<string, unknown> = {},
  options: { expiresIn?: number } = {},
  key = TEST_JWT_KEY,
): string {
  const now = Math.floor(Date.now() / 1000);
  const privateKey = privateKeyFrom(key);
  // The trusted kid even when another key signs: a forger would claim it.
  const { kid } = publicTokenKey(publicKeyOf(privateKeyFrom(TEST_JWT_KEY)));
  const body = `${encode({ alg: 'EdDSA', typ: 'at+jwt', kid })}.${encode({
    sub: 'user-1',
    email: 'alice@example.com',
    tenantId: TEST_TENANT,
    jti: randomUUID(),
    iss: 'tropis',
    iat: now,
    exp: now + (options.expiresIn ?? 900),
    ...claims,
  })}`;
  const signature = sign(null, Buffer.from(body), privateKey);
  return `${body}.${signature.toString('base64url')}`;
}

export interface TestVerifier {
  verifier: TokenVerifierService;
  kv: InMemoryKvAdapter;
  members: { findMember: jest.Mock };
  tenants: { find: jest.Mock };
}

export const activeTenant = (
  overrides: Partial<TenantRecord> = {},
): TenantRecord => ({
  id: TEST_TENANT as TenantId,
  name: 'Acme',
  status: 'active',
  selfSignup: true,
  ...overrides,
});

/**
 * The real TokenVerifierService over an in-memory kv and stub member and
 * tenant directories. The member holds `roles` (admin by default).
 */
export function testTokenVerifier(
  status: UserStatus | null = UserStatus.ACTIVE,
  roles: UserRole[] = [UserRole.ADMIN],
  tenant: TenantRecord | null = activeTenant(),
): TestVerifier {
  const kv = new InMemoryKvAdapter();
  const member: MemberAccess | null = status
    ? { status, roles, tokenVersion: 0 }
    : null;
  const members = { findMember: jest.fn().mockResolvedValue(member) };
  const tenants = { find: jest.fn().mockResolvedValue(tenant) };
  const verifier = new TokenVerifierService(
    testTokenKeys(),
    kv,
    members as unknown as MemberLookup,
    tenants as unknown as TenantLookup,
  );
  return { verifier, kv, members, tenants };
}

/**
 * Credentials as the RPC authentication interceptor would record them for a
 * token signed with TEST_JWT_KEY, resolved synchronously (signature and
 * expiry only) for controller unit tests.
 */
export function credentialsFor(token?: string): {
  token?: string;
  principal?: Principal;
  error?: unknown;
} {
  if (!token) return {};
  try {
    const [head, payload, signature] = token.split('.');
    const genuine = verify(
      null,
      Buffer.from(`${head}.${payload}`),
      createPublicKey(privateKeyFrom(TEST_JWT_KEY)),
      Buffer.from(signature, 'base64url'),
    );
    if (!genuine) throw new Error('forged');
    const c = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as {
      sub?: string;
      email?: string;
      roles?: string[];
      tenantId?: string;
      jti?: string;
      exp?: number;
    };
    if (!(Number(c.exp) * 1000 > Date.now())) throw new Error('expired');
    return {
      token,
      principal: {
        userId: String(c.sub),
        email: String(c.email ?? ''),
        roles: c.roles ?? [],
        tenantId: c.tenantId as TenantId,
        jti: String(c.jti),
        exp: Number(c.exp),
      },
    };
  } catch {
    return { token, error: new AppError('AUTH_TOKEN_INVALID') };
  }
}
