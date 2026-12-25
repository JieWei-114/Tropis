import {
  create,
  ScalarType,
  toBinary,
  type DescField,
  type DescMessage,
  type Message,
} from '@bufbuild/protobuf';
import { timestampFromMs, TimestampSchema } from '@bufbuild/protobuf/wkt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminApi } from '../admin';
import { createApi, type Api } from '../api';
import {
  EventResponseSchema,
  MinutelyStatsResponseSchema,
  StatsResponseSchema,
} from '../gen/analytics/v1/analytics_pb';
import { CurrentUserResponseSchema } from '../gen/auth/v1/auth_pb';
import {
  ListPointsEntriesResponseSchema,
  PointsAccountSchema,
} from '../gen/points/admin/v1/points_admin_pb';
import { InsightsResponseSchema } from '../gen/tracking/v1/tracking_pb';
import {
  ListOnboardingResponseSchema,
  ListUserPointsResponseSchema,
  ListUsersResponseSchema,
  UserSchema,
} from '../gen/user/admin/v1/user_admin_pb';
import { UserResponseSchema } from '../gen/user/v1/user_pb';
import { MetricsExportSchema } from '../gen/metrics/admin/v1/metrics_admin_pb';
import {
  ListAuditEntriesResponseSchema,
  ListDeadJobsResponseSchema,
  ListDeadMessagesResponseSchema,
  StackSchema,
} from '../gen/ops/admin/v1/ops_admin_pb';

/**
 * The facade copies answers field by field into its own types, so a field added
 * to a proto is silently dropped until somebody maps it. Here each field of an
 * answer is set on its own, and has to change what the caller gets.
 */

/** Fields the facade leaves out on purpose, as `message.field`, each with why. */
const LEFT_OUT = new Set<string>([]);

type Call = (api: Api, admin: AdminApi) => Promise<unknown>;
const ANSWERS: [DescMessage, Call][] = [
  [UserResponseSchema, (api) => api.fetchMe()],
  [CurrentUserResponseSchema, (api) => api.fetchCurrentUser()],
  [EventResponseSchema, (api) => api.fireEvent('page_view', 'u1')],
  [StatsResponseSchema, (api) => api.fetchStats()],
  [MinutelyStatsResponseSchema, (api) => api.fetchMinutelyStats()],
  [InsightsResponseSchema, (api) => api.fetchTrackingInsights()],
  [UserSchema, (_, admin) => admin.getUser('u1')],
  [ListUsersResponseSchema, (_, admin) => admin.listUsers()],
  [ListUserPointsResponseSchema, (_, admin) => admin.listUserPoints()],
  [ListOnboardingResponseSchema, (_, admin) => admin.listOnboardingWorkflows()],
  [PointsAccountSchema, (_, admin) => admin.getPointsAccount('u1')],
  [
    ListPointsEntriesResponseSchema,
    (_, admin) => admin.listPointsEntries({ userId: 'u1' }),
  ],
  [MetricsExportSchema, (_, admin) => admin.getMetricsExport('e1')],
  [StackSchema, (_, admin) => admin.getStack()],
  [ListDeadMessagesResponseSchema, (_, admin) => admin.listDeadMessages()],
  [ListDeadJobsResponseSchema, (_, admin) => admin.listDeadJobs()],
  [ListAuditEntriesResponseSchema, (_, admin) => admin.listAuditEntries()],
];

interface Change {
  field: string;
  before: Message;
  after: Message;
}

/** Text a facade that reads it as JSON takes too. */
const TEXT = '{"a":1}';

function scalar(type: ScalarType): unknown {
  switch (type) {
    case ScalarType.STRING:
      return TEXT;
    case ScalarType.BOOL:
      return true;
    case ScalarType.INT64:
    case ScalarType.UINT64:
      return 7n;
    default:
      return 7;
  }
}

/** The message without and with each field, the fields of messages in it too. */
function changes(schema: DescMessage): Change[] {
  return schema.fields.flatMap((field): Change[] => {
    if (field.proto.options?.deprecated) return [];
    const name = `${schema.name}.${field.name}`;
    const wrap = (value: unknown) =>
      create(schema, {
        [field.localName]: field.fieldKind === 'list' ? [value] : value,
      });
    const inner = messageOf(field);
    if (inner && inner.typeName !== TimestampSchema.typeName) {
      return changes(inner).map((c) => ({
        field: c.field,
        before: wrap(c.before),
        after: wrap(c.after),
      }));
    }
    const value = inner
      ? timestampFromMs(1_000)
      : field.name === 'status'
        ? 'inactive' // anything unknown is read as active
        : scalar(scalarOf(field));
    return [{ field: name, before: create(schema), after: wrap(value) }];
  });
}

const messageOf = (field: DescField): DescMessage | undefined =>
  field.fieldKind === 'message' ||
  (field.fieldKind === 'list' && field.listKind === 'message')
    ? field.message
    : undefined;

function scalarOf(field: DescField): ScalarType {
  if (field.fieldKind === 'scalar') return field.scalar;
  if (field.fieldKind === 'list' && field.listKind === 'scalar')
    return field.scalar;
  throw new Error(`Teach this test about ${String(field)}`);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('every field of an answer reaches the caller', () => {
  it.each(
    ANSWERS.map(([schema, call]) => [schema.typeName, schema, call] as const),
  )('%s', async (_name, schema, call) => {
    // Arrange
    const api = createApi({
      rpcBaseUrl: 'http://rpc.test',
      adminRpcBaseUrl: 'http://admin.test',
      restBaseUrl: 'http://api.test',
    });
    const read = async (message: Message) => {
      const body = toBinary(schema, message) as Uint8Array<ArrayBuffer>;
      vi.stubGlobal('fetch', () =>
        Promise.resolve(
          new Response(body, {
            headers: { 'content-type': 'application/proto' },
          }),
        ),
      );
      return JSON.stringify(await call(api, api.admin!));
    };

    // Act
    const dropped: string[] = [];
    for (const { field, before, after } of changes(schema)) {
      if ((await read(before)) === (await read(after))) dropped.push(field);
    }

    // Assert
    expect(dropped.filter((field) => !LEFT_OUT.has(field))).toEqual([]);
  });
});
