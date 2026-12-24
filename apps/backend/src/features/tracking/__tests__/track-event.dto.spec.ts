import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { TrackBatchDto } from '../dto/track-event.dto';
import { TRACKING_MAX_BATCH } from '../constants/tracking.constants';

const validEvent = () => ({
  eventId: 'c0ffee00-0000-4000-8000-000000000001',
  eventName: 'button_click',
  anonymousId: 'anon-1',
  sessionId: 'sess-1',
  page: '/users',
  timestamp: 1735689600000,
  props: { label: 'Create User' },
});

async function validateBatch(body: unknown) {
  return validate(plainToInstance(TrackBatchDto, body));
}

describe('TrackBatchDto validation', () => {
  it('accepts a valid batch', async () => {
    const errors = await validateBatch({ events: [validEvent()] });
    expect(errors).toHaveLength(0);
  });

  // The ClickHouse column is UUID and JSONEachRow rejects the whole batch on
  // one bad value; seconds mistaken for ms land rows in 1970, which every
  // `now() - INTERVAL n DAY` query then ignores.
  it.each([
    ['an empty batch', []],
    [
      `more than ${TRACKING_MAX_BATCH} events`,
      Array.from({ length: TRACKING_MAX_BATCH + 1 }, validEvent),
    ],
    ['a non-UUID eventId', [{ ...validEvent(), eventId: 'V1StGXR8_Z5jdHi6B' }]],
    ['a seconds timestamp', [{ ...validEvent(), timestamp: 1735689600 }]],
    ['an oversized string', [{ ...validEvent(), page: 'x'.repeat(2000) }]],
  ])('rejects %s', async (_what, events) => {
    const errors = await validateBatch({ events });
    expect(errors.length).toBeGreaterThan(0);
  });
});
