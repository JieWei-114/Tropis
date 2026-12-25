'use server';

import { TRACKING_EVENTS } from '@tropis/shared';
import { createSignedFetch } from '@tropis/sdk/server';
import { backendUrl, trackKey } from '@/lib/site';
import { traceHeaders } from '@/lib/trace-headers';
import { POLL_OPTIONS, type PollResult } from '../options';

/**
 * A Server Action: the form calls this function, which runs here. The browser
 * never sees the API key it signs with. It is an address anyone can post to,
 * so it takes nothing but one of the known options.
 *
 * Counted as a tracking event without a person in it: the ids are made up for
 * this one answer.
 */
export async function answerPoll(
  _before: PollResult,
  form: FormData,
): Promise<PollResult> {
  const choice = form.get('choice');
  if (!POLL_OPTIONS.some((option) => option === choice)) return 'choose';

  const base = backendUrl();
  const key = trackKey();
  if (!base || !key) return 'closed';

  try {
    const signedFetch = createSignedFetch({
      ...key,
      traceparent: () => traceHeaders().traceparent,
    });
    const answer = await signedFetch(`${base}/api/v1/track/secure`, {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            eventId: crypto.randomUUID(),
            eventName: TRACKING_EVENTS.POLL_ANSWER.name,
            anonymousId: crypto.randomUUID(),
            sessionId: crypto.randomUUID(),
            page: '/changelog',
            props: { poll: 'next', choice },
            timestamp: Date.now(),
          },
        ],
      }),
    });
    if (answer.ok) return 'done';
    console.warn(`a poll answer was refused: HTTP ${answer.status}`);
  } catch (error) {
    console.warn('a poll answer could not be sent:', error);
  }
  return 'failed';
}
