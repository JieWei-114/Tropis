import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { AnalyticsEvent } from '../../lib/api';
import { queryKeys } from '../tanstack/queryClient';
import { MAX_FEED, pushRecentEvents } from '../tanstack/useAnalyticsQuery';

const event = (eventId: string) => ({ eventId }) as AnalyticsEvent;

describe('pushRecentEvents', () => {
  it('puts the newest pushed event first, each once, and keeps the feed bounded', () => {
    const qc = new QueryClient();
    qc.setQueryData(
      queryKeys.analytics.recent(),
      Array.from({ length: MAX_FEED }, (_, i) => event(`old-${i}`)),
    );

    pushRecentEvents(qc, [event('new-1'), event('new-2'), event('new-2')]);
    pushRecentEvents(qc, [event('new-1')]); // redelivered

    const feed = qc.getQueryData<AnalyticsEvent[]>(
      queryKeys.analytics.recent(),
    )!;
    expect(feed.slice(0, 3).map((e) => e.eventId)).toEqual([
      'new-2',
      'new-1',
      'old-0',
    ]);
    expect(feed).toHaveLength(MAX_FEED);
  });
});
