/**
 * The admin facade: what an admin of a tenant and an operator of the platform
 * can do, over the admin tier. Separate from the public facade (api.ts)
 * because it talks to another endpoint, which may not be reachable from where
 * the public one is.
 */
import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt';
import type {
  CreateUserPayload,
  ListUsersOptions,
  PatchUserPayload,
  User,
  UserPage,
  UserPoint,
} from './types';
import { PATCHABLE } from './types';
import { Code, ConnectError } from '@connectrpc/connect';
import type { Refresher } from './auth/refresh';
import type { AdminSdk } from './client/index';
import type {
  OnboardingRun,
  User as AdminUser,
} from './gen/user/admin/v1/user_admin_pb';
import type { RequestOptions } from './rest/index';

export interface OnboardingWorkflow {
  workflowId: string;
  userId: string;
  /** 'RUNNING' | 'COMPLETED' | 'FAILED' | ... */
  status: string;
  /** ISO 8601 UTC, or null while unknown. */
  startTime: string | null;
  closeTime: string | null;
}

export interface OnboardingWorkflows {
  /** False when the workflow capability is off or unreachable. */
  available: boolean;
  summary: { running: number; completed: number };
  items: OnboardingWorkflow[];
}

export interface StackCapability {
  /** Capability name: documents, cache, messaging, ... */
  name: string;
  /** The technology behind it. */
  adapter: string;
  status: 'up' | 'down' | 'disabled';
  /** The server cannot run without it. */
  required: boolean;
}

/** What the process that answered runs on. */
export interface Stack {
  /** Its role; a role reports only the capabilities it loads. */
  role: string;
  status: 'ok' | 'error';
  capabilities: StackCapability[];
}

export interface AdminApi {
  /** Raw typed connect clients (tenants, API keys, dead letters included). */
  clients: AdminSdk;

  listUsers: (
    options?: ListUsersOptions,
    request?: RequestOptions,
  ) => Promise<UserPage>;
  getUser: (id: string, request?: RequestOptions) => Promise<User>;
  searchUsers: (
    query: string,
    size?: number,
    request?: RequestOptions,
  ) => Promise<User[]>;
  findSimilarUsers: (
    userId: string,
    limit?: number,
    request?: RequestOptions,
  ) => Promise<User[]>;
  /** Every user as a point on a plane, alike ones close together. */
  listUserPoints: (request?: RequestOptions) => Promise<UserPoint[]>;
  /**
   * Creates a user. `idempotencyKey` makes a retry safe: a repeat with the
   * same key answers the user the first made. One is generated per call when
   * none is given.
   */
  createUser: (
    body: CreateUserPayload,
    idempotencyKey?: string,
  ) => Promise<User>;
  /** Writes the fields given and no other. */
  updateUser: (id: string, body: PatchUserPayload) => Promise<User>;
  deleteUser: (id: string) => Promise<void>;
  /**
   * Removes a deleted user's personal data from every store now, instead of
   * when the retention period ends. Cannot be undone; refused
   * (FailedPrecondition) while the user is not deleted.
   */
  purgeUser: (id: string) => Promise<void>;
  /** Replaces every role the user has. */
  setUserRoles: (id: string, roles: string[]) => Promise<User>;
  listOnboardingWorkflows: (
    request?: RequestOptions,
  ) => Promise<OnboardingWorkflows>;
  /**
   * The user's onboarding run as it is now, then each change until it is
   * over. Rejects with NotFound when there is no run. Pass a `signal` to stop
   * watching.
   */
  watchOnboarding: (
    userId: string,
    request?: RequestOptions,
  ) => AsyncIterable<OnboardingWorkflow>;
  getStack: (request?: RequestOptions) => Promise<Stack>;
}

const iso = (time: Timestamp | undefined): string | null =>
  time ? timestampDate(time).toISOString() : null;

function toUser(u: AdminUser): User {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    age: u.age,
    status: (u.status || 'active') as User['status'],
    loginCount: u.loginCount,
    roles: u.roles,
  };
}

const toOnboarding = (r: OnboardingRun): OnboardingWorkflow => ({
  workflowId: r.workflowId,
  userId: r.userId,
  status: r.status,
  startTime: iso(r.startTime),
  closeTime: iso(r.closeTime),
});

export function createAdminApi(
  clients: AdminSdk,
  refresh?: Refresher,
): AdminApi {
  const { users, ops } = clients;
  return {
    clients,

    async listUsers({ pageSize = 0, pageToken = '' } = {}, request) {
      const res = await users.listUsers(
        { pageSize, pageToken },
        { signal: request?.signal },
      );
      return {
        users: res.users.map(toUser),
        nextPageToken: res.nextPageToken,
        totalSize: res.totalSize,
      };
    },

    async getUser(id, request) {
      return toUser(await users.getUser({ id }, { signal: request?.signal }));
    },

    async searchUsers(query, size = 10, request) {
      const res = await users.searchUsers(
        { query, pageSize: size },
        { signal: request?.signal },
      );
      return res.users.map(toUser);
    },

    async findSimilarUsers(userId, limit = 5, request) {
      const res = await users.listSimilarUsers(
        { userId, pageSize: limit },
        { signal: request?.signal },
      );
      return res.users.map(toUser);
    },

    async listUserPoints(request) {
      const res = await users.listUserPoints({}, { signal: request?.signal });
      return res.points.map(({ userId, name, status, x, y }) => ({
        userId,
        name,
        status: status === 'inactive' ? 'inactive' : 'active',
        x,
        y,
      }));
    },

    async createUser(body, idempotencyKey) {
      return toUser(
        await users.createUser({
          name: body.name,
          email: body.email,
          password: body.password,
          age: body.age ?? 0,
          idempotencyKey: idempotencyKey ?? globalThis.crypto.randomUUID(),
        }),
      );
    },

    async updateUser(id, body) {
      const { currentPassword, ...fields } = body;
      return toUser(
        await users.updateUser({
          ...fields,
          id,
          currentPassword,
          updateMask: { paths: PATCHABLE.filter((f) => body[f] !== undefined) },
        }),
      );
    },

    async deleteUser(id) {
      await users.deleteUser({ id });
    },

    async purgeUser(id) {
      await users.purgeUser({ id });
    },

    async setUserRoles(id, roles) {
      return toUser(await users.setUserRoles({ id, roles }));
    },

    async listOnboardingWorkflows(request) {
      const res = await users.listOnboarding({}, { signal: request?.signal });
      return {
        available: res.available,
        summary: { running: res.running, completed: res.completed },
        items: res.runs.map(toOnboarding),
      };
    },

    async *watchOnboarding(userId, request) {
      let last: OnboardingWorkflow | undefined;
      let refreshed = false;
      // The server ends every stream after a while (15 min); a run that is
      // not over by then is watched on.
      while (!last?.closeTime) {
        let answered = false;
        try {
          // 0: no deadline. The transport's is for calls that answer once.
          for await (const run of users.watchOnboarding(
            { userId },
            { signal: request?.signal, timeoutMs: 0 },
          )) {
            answered = true;
            refreshed = false;
            const now = toOnboarding(run);
            // Watched on, it starts with what was last seen.
            if (now.status === last?.status) continue;
            last = now;
            yield now;
          }
        } catch (err) {
          // The transport refreshes and repeats unary calls only: a stream
          // cannot be repeated without its reader noticing, except here,
          // before the first message.
          const expired =
            ConnectError.from(err).code === Code.Unauthenticated &&
            !refreshed &&
            !!refresh;
          if (!expired || !(await refresh())) throw err;
          refreshed = true;
          continue;
        }
        if (!answered) return;
      }
    },

    async getStack(request) {
      const res = await ops.getStack({}, { signal: request?.signal });
      return {
        role: res.role,
        status: res.status as Stack['status'],
        capabilities: res.capabilities.map((c) => ({
          name: c.name,
          adapter: c.adapter,
          status: c.status as StackCapability['status'],
          required: c.required,
        })),
      };
    },
  };
}
