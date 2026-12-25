/**
 * The admin facade: what an admin of a tenant and an operator of the platform
 * can do, over the admin tier. Separate from the public facade (api.ts)
 * because it talks to another endpoint, which may not be reachable from where
 * the public one is.
 */
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import type {
  CreateUserPayload,
  ListUsersOptions,
  PatchUserPayload,
  User,
  UserPage,
  UserPoint,
} from './types';
import { isoTime, PATCHABLE } from './types';
import { Code, ConnectError } from '@connectrpc/connect';
import type { Refresher } from './auth/refresh';
import type { AdminSdk } from './client/index';
import type {
  OnboardingRun,
  User as AdminUser,
} from './gen/user/admin/v1/user_admin_pb';
import type { Member as RpcMember } from './gen/membership/admin/v1/membership_admin_pb';
import type { MetricsExport as RpcMetricsExport } from './gen/metrics/admin/v1/metrics_admin_pb';
import type { PointsEntry as RpcPointsEntry } from './gen/points/admin/v1/points_admin_pb';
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

/**
 * A message a subscription gave up on. Its content stays on the server: it can
 * hold personal data.
 */
export interface DeadMessage {
  /** Names it to redriveMessages. */
  id: string;
  topic: string;
  /** Who gave it up; empty when the broker did not say. */
  subscription: string;
  eventId: string;
  eventType: string;
  /** Empty for an event of no tenant. */
  tenantId: string;
  /**
   * 'poison' (can never be handled), 'exhausted' (spent its attempts), or
   * empty: the broker set it aside, as it kept ending the consumer.
   */
  reason: string;
  error: string;
  /** How often it was tried; 0 when unknown. */
  attempts: number;
  /** ISO 8601 UTC. */
  failedAt: string | null;
}

export interface DeadMessages {
  /** Oldest first. */
  messages: DeadMessage[];
  /** There are more than these. */
  more: boolean;
}

/** One by `id`, or the oldest `count` of a subscription. */
export interface RedriveMessagesPayload {
  topic: string;
  subscription?: string;
  id?: string;
  count?: number;
}

/** A background job that spent its attempts. */
export interface DeadJob {
  id: string;
  /** The queue it ran on, and will run on again. */
  queue: string;
  name: string;
  failReason: string;
  /** Empty for a job of no tenant. */
  tenantId: string;
  /** 0 when unknown. */
  attempts: number;
  failedAt: string | null;
}

export interface DeadJobs {
  /** Oldest first. */
  jobs: DeadJob[];
  more: boolean;
}

/** Who did what in the caller's tenant, and what came of it. */
export interface AuditEntry {
  id: string;
  at: string | null;
  /** `<what>.<done>`, as in `user.update`. */
  action: string;
  /** Empty when nobody was signed in. */
  actorUserId: string;
  /** Empty for somebody who is gone, or no person. */
  actorName: string;
  /** The service that acted for them, if one did. */
  caller: string;
  resource: string;
  target: string;
  /** Set when the target is one of the tenant's people. */
  targetName: string;
  transport: string;
  outcome: 'success' | 'error';
  error: string;
  traceId: string;
}

export interface AuditPage {
  /** Newest first. */
  entries: AuditEntry[];
  nextPageToken: string;
  /** Every action of the period; on the first page only. */
  actions: string[];
}

export interface ListAuditOptions {
  actorUserId?: string;
  action?: string;
  outcome?: AuditEntry['outcome'];
  /** The last seven days without them; at most 366. */
  from?: Date;
  /** Not included. */
  to?: Date;
  pageSize?: number;
  pageToken?: string;
}

export const POINTS_REASONS = [
  'reward',
  'purchase',
  'correction',
  'other',
] as const;
export type PointsReason = (typeof POINTS_REASONS)[number];

/** One metric of the tenant per period, as the data platform computes it. */
export const EXPORT_METRICS = [
  'daily_active_users',
  'signup_funnel',
  'retention_cohorts',
  'events_per_tenant',
] as const;
export type ExportMetric = (typeof EXPORT_METRICS)[number];

export interface MetricsExportPayload {
  metric: ExportMetric;
  /** YYYY-MM-DD in UTC, both included; at most 366 days. */
  firstDay: string;
  lastDay: string;
}

export interface MetricsExport extends MetricsExportPayload {
  id: string;
  status: 'pending' | 'ready' | 'failed';
  /** 0 until it is ready. */
  rowCount: number;
  /** The CSV file, for some minutes; null until it is ready. */
  downloadUrl: string | null;
  createdBy: string;
  createdAt: string | null;
  /** null while it is pending. */
  finishedAt: string | null;
  /** The export and its file are deleted then. */
  expiresAt: string | null;
}

/** What somebody has in the points ledger. */
export interface PointsAccount {
  userId: string;
  balance: number;
  entryCount: number;
  /** ISO 8601 UTC, or null while there is no entry. */
  lastEntryAt: string | null;
}

/** One line of a ledger. It never changes; a mistake is undone by another. */
export interface PointsEntry {
  number: number;
  type: 'granted' | 'spent' | 'reversed';
  /** Signed: what it did to the balance. */
  change: number;
  /** After it. */
  balance: number;
  /** Null for an undo. */
  reason: PointsReason | null;
  note: string;
  /** It had a note, which went with the person's erased data. */
  noteErased: boolean;
  /** The entry it takes back, or null. */
  undoes: number | null;
  /** The entry that took this one back, or null. */
  undoneBy: number | null;
  createdBy: string;
  createdAt: string | null;
}

export interface PointsEntryPage {
  entries: PointsEntry[];
  nextPageToken: string;
}

export interface MovePointsPayload {
  userId: string;
  points: number;
  reason: PointsReason;
  note?: string;
}

export interface Member {
  userId: string;
  /** Empty once removed. */
  name: string;
  /** Their account was deleted; the chains they are part of keep them. */
  removed: boolean;
}

export interface MemberPage {
  /** False when the membership graph is switched off. */
  available: boolean;
  members: Member[];
  nextPageToken: string;
}

/** Who invited somebody, back to whoever came first. */
export interface InvitationChain {
  /** False when the membership graph is switched off. */
  available: boolean;
  /** The one asked about; null when it is off. */
  member: Member | null;
  /** Their inviter first, then the inviter of that one, 10 at most. */
  inviters: Member[];
  /** The chain goes on: ask again for the last of `inviters`. */
  more: boolean;
}

export interface ListMembersOptions {
  /** Only the people this user invited; everybody without it. */
  invitedBy?: string;
  pageSize?: number;
  pageToken?: string;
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

  /**
   * Of every tenant, so for platform operators only, like the calls below up
   * to redriveJob. Listing takes nothing: the messages stay where they are.
   */
  listDeadMessages: (
    options?: { topic?: string; subscription?: string; pageSize?: number },
    request?: RequestOptions,
  ) => Promise<DeadMessages>;
  /**
   * Hands messages to the subscription that gave them up again, and answers
   * how many: 0 when somebody else was first.
   */
  redriveMessages: (body: RedriveMessagesPayload) => Promise<number>;
  listDeadJobs: (
    options?: { pageSize?: number },
    request?: RequestOptions,
  ) => Promise<DeadJobs>;
  /** Runs a job again with a fresh number of attempts. */
  redriveJob: (id: string) => Promise<void>;
  /** The audit log of the caller's own tenant, for its admins. */
  listAuditEntries: (
    options?: ListAuditOptions,
    request?: RequestOptions,
  ) => Promise<AuditPage>;

  /** The members in the order they joined, or those one of them invited. */
  listMembers: (
    options?: ListMembersOptions,
    request?: RequestOptions,
  ) => Promise<MemberPage>;
  getInvitationChain: (
    userId: string,
    request?: RequestOptions,
  ) => Promise<InvitationChain>;

  /** What somebody has, or had at `at`. */
  getPointsAccount: (
    userId: string,
    at?: Date,
    request?: RequestOptions,
  ) => Promise<PointsAccount>;
  /** Their entries, newest first. */
  listPointsEntries: (
    options: { userId: string; pageSize?: number; pageToken?: string },
    request?: RequestOptions,
  ) => Promise<PointsEntryPage>;
  /** `idempotencyKey` makes a retry safe, as in createUser. */
  grantPoints: (
    body: MovePointsPayload,
    idempotencyKey?: string,
  ) => Promise<PointsEntry>;
  /** Refused (FailedPrecondition) when the balance is not enough. */
  spendPoints: (
    body: MovePointsPayload,
    idempotencyKey?: string,
  ) => Promise<PointsEntry>;
  /** Takes an entry back with an opposite one. */
  reversePointsEntry: (
    body: { userId: string; number: number; note?: string },
    idempotencyKey?: string,
  ) => Promise<PointsEntry>;

  /** Starts an export; read it with getMetricsExport until it is not pending. */
  createMetricsExport: (
    body: MetricsExportPayload,
    idempotencyKey?: string,
  ) => Promise<MetricsExport>;
  getMetricsExport: (
    id: string,
    request?: RequestOptions,
  ) => Promise<MetricsExport>;
}

function toUser(u: AdminUser): User {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    age: u.age,
    status: (u.status || 'active') as User['status'],
    loginCount: u.loginCount,
    roles: u.roles,
    createdAt: isoTime(u.createTime),
    updatedAt: isoTime(u.updateTime),
  };
}

const toOnboarding = (r: OnboardingRun): OnboardingWorkflow => ({
  workflowId: r.workflowId,
  userId: r.userId,
  status: r.status,
  startTime: isoTime(r.startTime),
  closeTime: isoTime(r.closeTime),
});

const toMember = ({ userId, name, removed }: RpcMember): Member => ({
  userId,
  name,
  removed,
});

const toPointsEntry = (e: RpcPointsEntry): PointsEntry => ({
  number: e.number,
  type: e.type as PointsEntry['type'],
  change: e.change,
  balance: e.balance,
  reason: (e.reason || null) as PointsReason | null,
  note: e.note,
  noteErased: e.noteErased,
  undoes: e.undoes || null,
  undoneBy: e.undoneBy || null,
  createdBy: e.createdBy,
  createdAt: isoTime(e.createdAt),
});

const toMetricsExport = (e: RpcMetricsExport): MetricsExport => ({
  id: e.id,
  metric: e.metric as ExportMetric,
  firstDay: e.firstDay,
  lastDay: e.lastDay,
  status: e.status as MetricsExport['status'],
  rowCount: e.rowCount,
  downloadUrl: e.downloadUrl || null,
  createdBy: e.createdBy,
  createdAt: isoTime(e.createTime),
  finishedAt: isoTime(e.finishTime),
  expiresAt: isoTime(e.expireTime),
});

export function createAdminApi(
  clients: AdminSdk,
  refresh?: Refresher,
  getUserId?: () => string | null,
): AdminApi {
  const { users, ops, points, membership, metrics } = clients;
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
      const caller = getUserId?.();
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
          if (caller && getUserId?.() !== caller) throw err; // somebody else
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

    async listDeadMessages(options = {}, request) {
      const { messages, more } = await ops.listDeadMessages(options, {
        signal: request?.signal,
      });
      return {
        messages: messages.map((m) => ({
          id: m.id,
          topic: m.topic,
          subscription: m.subscription,
          eventId: m.eventId,
          eventType: m.eventType,
          tenantId: m.tenantId,
          reason: m.reason,
          error: m.error,
          attempts: m.attempts,
          failedAt: isoTime(m.failTime),
        })),
        more,
      };
    },

    async redriveMessages(body) {
      return (await ops.redriveMessages(body)).count;
    },

    async listDeadJobs(options = {}, request) {
      const { jobs, more } = await ops.listDeadJobs(options, {
        signal: request?.signal,
      });
      return {
        jobs: jobs.map((j) => ({
          id: j.id,
          queue: j.queue,
          name: j.name,
          failReason: j.failReason,
          tenantId: j.tenantId,
          attempts: j.attempts,
          failedAt: isoTime(j.failTime),
        })),
        more,
      };
    },

    async redriveJob(id) {
      await ops.redriveJob({ id });
    },

    async listAuditEntries({ from, to, ...options } = {}, request) {
      const res = await ops.listAuditEntries(
        {
          ...options,
          startTime: from && timestampFromDate(from),
          endTime: to && timestampFromDate(to),
        },
        { signal: request?.signal },
      );
      return {
        entries: res.entries.map((e) => ({
          id: e.id,
          at: isoTime(e.time),
          action: e.action,
          actorUserId: e.actorUserId,
          actorName: e.actorName,
          caller: e.caller,
          resource: e.resource,
          target: e.target,
          targetName: e.targetName,
          transport: e.transport,
          outcome: e.outcome as AuditEntry['outcome'],
          error: e.error,
          traceId: e.traceId,
        })),
        nextPageToken: res.nextPageToken,
        actions: res.actions,
      };
    },

    async listMembers(options = {}, request) {
      const { available, members, nextPageToken } =
        await membership.listMembers(options, { signal: request?.signal });
      return { available, members: members.map(toMember), nextPageToken };
    },

    async getInvitationChain(userId, request) {
      const { available, member, inviters, more } =
        await membership.getInvitationChain(
          { userId },
          { signal: request?.signal },
        );
      return {
        available,
        member: member ? toMember(member) : null,
        inviters: inviters.map(toMember),
        more,
      };
    },

    async getPointsAccount(userId, at, request) {
      const res = await points.getPointsAccount(
        { userId, at: at && timestampFromDate(at) },
        { signal: request?.signal },
      );
      return {
        userId: res.userId,
        balance: res.balance,
        entryCount: res.entryCount,
        lastEntryAt: isoTime(res.lastEntryAt),
      };
    },

    async listPointsEntries({ userId, pageSize = 0, pageToken = '' }, request) {
      const res = await points.listPointsEntries(
        { userId, pageSize, pageToken },
        { signal: request?.signal },
      );
      return {
        entries: res.entries.map(toPointsEntry),
        nextPageToken: res.nextPageToken,
      };
    },

    async grantPoints(body, idempotencyKey = globalThis.crypto.randomUUID()) {
      return toPointsEntry(
        await points.grantPoints({ ...body, idempotencyKey }),
      );
    },

    async spendPoints(body, idempotencyKey = globalThis.crypto.randomUUID()) {
      return toPointsEntry(
        await points.spendPoints({ ...body, idempotencyKey }),
      );
    },

    async reversePointsEntry(
      body,
      idempotencyKey = globalThis.crypto.randomUUID(),
    ) {
      return toPointsEntry(
        await points.reversePointsEntry({ ...body, idempotencyKey }),
      );
    },

    async createMetricsExport(
      body,
      idempotencyKey = globalThis.crypto.randomUUID(),
    ) {
      return toMetricsExport(
        await metrics.createMetricsExport({ ...body, idempotencyKey }),
      );
    },

    async getMetricsExport(id, request) {
      return toMetricsExport(
        await metrics.getMetricsExport({ id }, { signal: request?.signal }),
      );
    },
  };
}
