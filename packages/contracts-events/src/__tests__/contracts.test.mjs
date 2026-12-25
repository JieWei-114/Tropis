import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const {
  EVENT_TYPES,
  EventDataError,
  USER_EVENTS_TOPIC,
  contractFor,
  decodeEventData,
  encodeEventData,
  listEventContracts,
  topicOf,
} = require('../../dist/index.js');

const here = dirname(fileURLToPath(import.meta.url));
const TESTDATA = join(here, '../../../../proto/events/v1/testdata');
const vectors = (type) =>
  JSON.parse(readFileSync(join(TESTDATA, `${type}.json`), 'utf8'));

test('every contract has golden vectors, and every vector file a contract', () => {
  const files = readdirSync(TESTDATA)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
  const types = listEventContracts()
    .map((c) => c.type)
    .sort();
  assert.deepEqual(files, types);
});

// The wire did not move when the proto became the source: what publishers
// send today encodes to itself.
for (const { type } of listEventContracts()) {
  test(`${type}: today's wire data encodes unchanged and decodes`, () => {
    for (const data of vectors(type)) {
      assert.deepEqual(encodeEventData(type, data), data);
      assert.deepEqual(decodeEventData(type, data), data);
    }
  });
}

// Entries queued before the field existed are still delivered.
test('an audit entry without a target still decodes', () => {
  const type = EVENT_TYPES.AUDIT_ENTRY_RECORDED;
  const { target: _, ...before } = vectors(type)[0];
  assert.deepEqual(decodeEventData(type, before), before);
});

test('the type and topic come from the proto option', () => {
  assert.equal(contractFor(EVENT_TYPES.USER_CREATED).topic, 'user-events');
  assert.equal(USER_EVENTS_TOPIC, 'user-events');
  assert.equal(
    topicOf(EVENT_TYPES.ANALYTICS_EVENT_RECORDED),
    'analytics-events',
  );
  assert.equal(topicOf(EVENT_TYPES.TRACKING_BATCH_RECEIVED), 'tracking-events');
});

test('the publisher drops undefined and writes implicit fields, as JSON.stringify did', () => {
  const data = encodeEventData(EVENT_TYPES.USER_UPDATED, {
    userId: 'u',
    tenantId: 't',
    name: 'n',
    email: 'e',
    age: undefined,
    loginCount: 0,
    roles: [],
  });
  assert.deepEqual(data, {
    userId: 'u',
    tenantId: 't',
    name: 'n',
    email: 'e',
    loginCount: 0,
    roles: [],
  });
});

test('the publisher refuses an unknown field or a wrong type', () => {
  assert.throws(
    () =>
      encodeEventData(EVENT_TYPES.USER_DELETED, {
        userId: 'u',
        tenantId: 't',
        email: 'e',
        extra: 1,
      }),
    EventDataError,
  );
  assert.throws(
    () =>
      encodeEventData(EVENT_TYPES.USER_UPDATED, {
        userId: 'u',
        loginCount: 'many',
      }),
    EventDataError,
  );
});

test('a consumer accepts fields it does not know and keeps absent ones absent', () => {
  const sent = { userId: 'u', addedLater: true };
  // No email or tenantId is filled in: a consumer's fallback for a missing
  // field must still see it missing.
  assert.deepEqual(decodeEventData(EVENT_TYPES.USER_DELETED, sent), sent);
});

test('a consumer refuses data of the wrong type (it goes to the dead-letter topic)', () => {
  assert.throws(
    () =>
      decodeEventData(EVENT_TYPES.ANALYTICS_EVENT_RECORDED, {
        timestamp: 'yesterday',
      }),
    EventDataError,
  );
});

test('an event without a contract passes through', () => {
  const data = { anything: [1, 'two'] };
  assert.deepEqual(encodeEventData(EVENT_TYPES.MESSAGE_PUBLISHED, data), data);
  assert.equal(contractFor(EVENT_TYPES.MESSAGE_PUBLISHED), undefined);
});
