import {
  create,
  type DescMessage,
  type MessageInitShape,
} from '@bufbuild/protobuf';
import { ANALYTICS_EVENT_TYPES } from '@tropis/shared';
import { rpcFieldViolations } from '../rpc-validation';
import {
  API_KEY_EXPIRY_DAYS_MAX,
  API_KEY_NAME_MAX,
  API_KEY_OVERLAP_HOURS_MAX,
  API_KEY_REQUESTS_PER_MINUTE_MAX,
} from '../../../foundation/api-keys/constants/api-key.constants';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../../../foundation/identity/constants/password.constants';
import {
  TENANT_ROLES,
  UserStatus,
} from '../../../foundation/user/constants/user.enums';
import { REBUILDABLE_PROJECTIONS } from '../../../foundation/user/constants/user-effects.constants';
import { CreateEventRequestSchema } from '../../../gen/analytics/v1/analytics_pb';
import {
  CreateApiKeyRequestSchema,
  RotateApiKeyRequestSchema,
} from '../../../gen/apikey/admin/v1/api_key_admin_pb';
import {
  RebuildProjectionRequestSchema,
  RedriveOutboxRequestSchema,
} from '../../../gen/ops/admin/v1/ops_admin_pb';
import { UpdateTenantRequestSchema } from '../../../gen/tenant/admin/v1/tenant_admin_pb';
import {
  ListUsersRequestSchema,
  SetUserRolesRequestSchema,
  UpdateUserRequestSchema,
} from '../../../gen/user/admin/v1/user_admin_pb';
import { SignUpRequestSchema } from '../../../gen/user/v1/user_pb';
import { API_KEY_SCOPES } from '../../../kernel/auth/api-key-directory.port';
import { TENANT_STATUSES } from '../../../kernel/tenant/tenant-directory.port';

/** The fields a request is refused for. */
function refused<T extends DescMessage>(
  schema: T,
  init: MessageInitShape<T>,
): string[] {
  const violations = rpcFieldViolations(schema, create(schema, init));
  return [...new Set(violations.map((v) => v.field))];
}

const signUp = { name: 'Alice', email: 'a@example.com', password: 'password1' };
const apiKey = { name: 'Partner', scopes: ['tracking:write'] };

describe('request rules of the contracts', () => {
  // The values and limits are written twice, in the proto and in the code
  // that uses them; this is what keeps the two the same.
  describe('match the constants of the code', () => {
    it.each<[string, DescMessage, string, readonly string[], object]>([
      [
        'event types',
        CreateEventRequestSchema,
        'eventType',
        Object.values(ANALYTICS_EVENT_TYPES),
        {},
      ],
      [
        'projections',
        RebuildProjectionRequestSchema,
        'projection',
        REBUILDABLE_PROJECTIONS,
        {},
      ],
      [
        'tenant statuses',
        UpdateTenantRequestSchema,
        'status',
        TENANT_STATUSES,
        { id: 'acme' },
      ],
      [
        'user statuses',
        UpdateUserRequestSchema,
        'status',
        Object.values(UserStatus),
        { id: 'u1' },
      ],
    ])('%s', (_what, schema, field, values, rest) => {
      for (const value of values) {
        expect(refused(schema, { ...rest, [field]: value })).toEqual([]);
      }
      expect(refused(schema, { ...rest, [field]: 'other' })).toHaveLength(1);
    });

    it('roles a tenant admin may give, never operator', () => {
      const roles = (...given: string[]) =>
        refused(SetUserRolesRequestSchema, { id: 'u1', roles: given });
      expect(roles(...TENANT_ROLES)).toEqual([]);
      expect(roles('operator')).toEqual(['roles.0']);
      expect(roles('admin', 'admin')).toEqual(['roles']);
      expect(roles()).toEqual(['roles']);
    });

    it('scopes of an API key', () => {
      const key = (scopes: string[]) =>
        refused(CreateApiKeyRequestSchema, { ...apiKey, scopes });
      expect(key([...API_KEY_SCOPES])).toEqual([]);
      expect(key(['everything'])).toEqual(['scopes.0']);
      expect(key([])).toEqual(['scopes']);
    });

    it.each<[string, DescMessage, object, string, number]>([
      [
        'expires_in_days',
        CreateApiKeyRequestSchema,
        apiKey,
        'expiresInDays',
        API_KEY_EXPIRY_DAYS_MAX,
      ],
      [
        'requests_per_minute',
        CreateApiKeyRequestSchema,
        apiKey,
        'requestsPerMinute',
        API_KEY_REQUESTS_PER_MINUTE_MAX,
      ],
      [
        'overlap_hours',
        RotateApiKeyRequestSchema,
        { id: 'k1' },
        'overlapHours',
        API_KEY_OVERLAP_HOURS_MAX,
      ],
    ])('the range of %s', (name, schema, rest, field, max) => {
      const at = (value: number) =>
        refused(schema, { ...rest, [field]: value });
      expect([at(0), at(max)]).toEqual([[], []]);
      expect([at(-1), at(max + 1)]).toEqual([[name], [name]]);
    });

    it('the length of a password and of a key name', () => {
      const password = (length: number) =>
        refused(SignUpRequestSchema, {
          ...signUp,
          password: 'x'.repeat(length),
        });
      const name = (length: number) =>
        refused(CreateApiKeyRequestSchema, {
          ...apiKey,
          name: 'x'.repeat(length),
        });
      expect(password(PASSWORD_MIN_LENGTH)).toEqual([]);
      expect(password(PASSWORD_MAX_LENGTH)).toEqual([]);
      expect(password(PASSWORD_MIN_LENGTH - 1)).toEqual(['password']);
      expect(password(PASSWORD_MAX_LENGTH + 1)).toEqual(['password']);
      expect(name(API_KEY_NAME_MAX)).toEqual([]);
      expect(name(API_KEY_NAME_MAX + 1)).toEqual(['name']);
    });
  });

  it.each([
    'a@example.com',
    'A.B+tag@sub.example.co.uk',
    "o'b@example.com",
    'é@example.com',
    'a@例え.jp',
    'a@xn--r8jz45g.jp',
  ])('accept the email %s', (email) => {
    expect(refused(SignUpRequestSchema, { ...signUp, email })).toEqual([]);
  });

  it.each([
    '',
    'a@localhost',
    'a..b@example.com',
    '.a@example.com',
    'a@-example.com',
    'a@127.0.0.1',
    'a@example.com, b@example.com',
    'Bob <a@example.com>',
    'a@example.com\n',
    `${'x'.repeat(65)}@example.com`,
  ])('refuse the email %j', (email) => {
    expect(refused(SignUpRequestSchema, { ...signUp, email })).toEqual([
      'email',
    ]);
  });

  it('refuse markup and control characters in a name', () => {
    const name = (value: string) =>
      refused(SignUpRequestSchema, { ...signUp, name: value });
    expect(name('Zoë 王小明')).toEqual([]);
    expect(name('<b>Eve</b>')).toEqual(['name']);
    expect(name('Eve\u0000')).toEqual(['name']);
  });

  it('take an empty optional field as not set', () => {
    expect(refused(UpdateUserRequestSchema, { id: 'u1' })).toEqual([]);
  });

  // Reproduces the bug: the DTO never saw a oneof, so every redrive and skip
  // of a dead outbox event was refused, the valid ones too.
  it('accept a dead outbox event by id or by aggregate, and require one', () => {
    const redrive = (
      target?: MessageInitShape<typeof RedriveOutboxRequestSchema>['target'],
    ) => refused(RedriveOutboxRequestSchema, { target });
    expect(redrive({ case: 'id', value: '507f1f77bcf86cd799439011' })).toEqual(
      [],
    );
    expect(redrive({ case: 'aggregateId', value: 'user-1' })).toEqual([]);
    expect(redrive({ case: 'id', value: 'user-1' })).toEqual(['id']);
    expect(redrive()).toEqual(['target']);
  });

  it('name the proto field in the text a person reads', () => {
    const [violation] = rpcFieldViolations(
      ListUsersRequestSchema,
      create(ListUsersRequestSchema, { pageSize: -1 }),
    );
    expect(violation.field).toBe('page_size');
    expect(violation.description).toMatch(/^page_size must be /);
  });
});
