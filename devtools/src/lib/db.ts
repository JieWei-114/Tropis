/**
 * Direct database access, for the first of each only: the first tenant, its
 * first admin and the first operator, whom nobody is there yet to authorize.
 * Host/DB access is a trust level the network API does not have. Everything
 * after them goes through the admin RPC tier, which leaves an audit entry.
 */
import * as path from 'path';
import { config } from 'dotenv';
import mongoose from 'mongoose';

// The backend's own file, so the tools and the backend use one database. Only
// this one value is taken: the rest of the file must not change the tools.
const backend = config({
  path: path.resolve(import.meta.dirname, '../../../apps/backend/.env'),
  processEnv: {},
}).parsed;

export const MONGODB_URI =
  process.env.MONGODB_URI ??
  backend?.MONGODB_URI ??
  'mongodb://localhost:27018/tropis?directConnection=true';

/** Host and database, for the terminal: the full URI can hold a password. */
export const MONGODB_PLACE = MONGODB_URI.replace(
  /^[^:]+:\/\/(?:.*@)?([^?]*).*$/,
  '$1',
);

const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export interface TenantInput {
  id: string;
  name: string;
  selfSignup: boolean;
  region?: string;
  status?: 'active' | 'suspended';
}

export async function withDb<T>(fn: () => Promise<T>): Promise<T> {
  await mongoose.connect(MONGODB_URI);
  try {
    return await fn();
  } finally {
    await mongoose.disconnect();
  }
}

/**
 * Creates the tenant in the registry, or updates its name, status and self
 * sign-up flag. Same document shape as the backend's `tenants` collection.
 * Running processes see a change within a minute (their directory cache).
 */
export async function registerTenant(input: TenantInput): Promise<void> {
  if (!TENANT_ID.test(input.id)) {
    throw new Error(
      `Invalid tenant id ${JSON.stringify(input.id)} (1-128 of [A-Za-z0-9_.-])`,
    );
  }
  const now = new Date();
  await mongoose.connection.collection<{ _id: string }>('tenants').updateOne(
    { _id: input.id },
    {
      $set: {
        name: input.name,
        status: input.status ?? 'active',
        selfSignup: input.selfSignup,
        ...(input.region && { region: input.region }),
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true },
  );
}

const INTERNAL_RPC_URL =
  process.env.INTERNAL_RPC_URL ?? 'http://localhost:50061';

/**
 * The id of the user with this email, or null. Asked of the backend's internal
 * tier: emails are encrypted in the database, so no query finds one there.
 */
export async function userIdOf(
  tenantId: string,
  email: string,
): Promise<string | null> {
  const token = process.env.SERVICE_TOKEN ?? backend?.SERVICE_TOKEN;
  if (!token) {
    throw new Error('Set SERVICE_TOKEN (apps/backend/.env has the local one)');
  }
  const res = await fetch(
    `${INTERNAL_RPC_URL}/tropis.user.internal.v1.UserInternalService/GetUserByEmail`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-service-token': token,
        'x-tenant-id': tenantId,
      },
      body: JSON.stringify({ email }),
    },
  ).catch(() => {
    throw new Error(
      `The backend's internal tier does not answer at ${INTERNAL_RPC_URL}. Start it (make dev), or name the user with USER_ID=<id>.`,
    );
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GetUserByEmail: HTTP ${res.status}`);
  return ((await res.json()) as { id: string }).id;
}

/** Adds a role to this user of the tenant. */
export async function grantRole(
  tenantId: string,
  userId: string,
  role: 'admin' | 'operator',
): Promise<'granted' | 'already' | 'missing'> {
  if (!mongoose.isValidObjectId(userId)) return 'missing';
  const users = mongoose.connection.collection('users');
  const _id = new mongoose.Types.ObjectId(userId);
  const existing = await users.findOne({ _id, tenantId, deletedAt: null });
  if (!existing) return 'missing';
  if ((existing.roles as string[] | undefined)?.includes(role)) {
    return 'already';
  }
  // $addToSet, not $set: $set would drop the roles the user already has.
  await users.updateOne({ _id }, { $addToSet: { roles: role } });
  return 'granted';
}
