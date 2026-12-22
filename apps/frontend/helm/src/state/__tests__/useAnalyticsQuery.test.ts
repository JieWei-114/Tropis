import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { AnalyticsEvent } from '../../lib/api';
import { queryKeys } from '../tanstack/queryClient';
import { MAX_FEED, pushRecentEvent } from '../tanstack/useAnalyticsQuery';

const event = (eventId: string) => ({ eventId }) as AnalyticsEvent;

describe('pushRecentEvent', () => {
  it('puts a pushed event first, once, and keeps the feed bounded', () => {
    const qc = new QueryClient();
    qc.setQueryData(
      queryKeys.analytics.recent(),
      Array.from({ length: MAX_FEED }, (_, i) => event(`old-${i}`)),
    );

    pushRecentEvent(qc, event('new'));
    pushRecentEvent(qc, event('new')); // redelivered

    const feed = qc.getQueryData<AnalyticsEvent[]>(
      queryKeys.analytics.recent(),
    )!;
    expect(feed[0].eventId).toBe('new');
    expect(feed.filter((e) => e.eventId === 'new')).toHaveLength(1);
    expect(feed).toHaveLength(MAX_FEED);
  });
});
