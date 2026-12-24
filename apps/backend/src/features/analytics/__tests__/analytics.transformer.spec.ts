import { timestampDate } from '@bufbuild/protobuf/wkt';
import { AnalyticsTransformer } from '../transformers/analytics.transformer';

const MS = 1700000000123;
const iso = (t: unknown) =>
  timestampDate(t as Parameters<typeof timestampDate>[0]).toISOString();

describe('AnalyticsTransformer timestamps', () => {
  it('sends event, cache, last-seen and window times also as Timestamps', () => {
    const at = new Date(MS).toISOString();
    const e = AnalyticsTransformer.toRpcEvent({
      eventId: 'e',
      eventType: 'page_view',
      userId: 'u',
      metadata: {},
      timestamp: MS,
    });
    const stats = AnalyticsTransformer.toRpcStats({
      totalEvents: 1,
      byType: [{ eventType: 'page_view', count: 1, lastSeen: MS }],
      cachedAt: MS,
      fromCache: false,
    });
    const minutely = AnalyticsTransformer.toRpcMinutely([
      { windowMs: MS, eventType: 'page_view', count: 2 },
    ]);

    expect(e.timestamp).toBe(BigInt(MS));
    expect(
      [
        e.eventTime,
        stats.cacheTime,
        stats.byType?.[0]?.lastSeenTime,
        minutely.stats?.[0]?.windowStartTime,
      ].map(iso),
    ).toEqual([at, at, at, at]);
  });
});
