/**
 * What stays open while someone is signed in: the event stream (SSE), which
 * says what changed, and presence (Socket.IO), which says who is here. Both
 * use the api's session, so they reconnect with the token it refreshed.
 */
import { createEventStream, createPresence } from '@tropis/sdk/realtime';
import { api } from './api';
import { client } from './appUpdate';
import { env } from './env';

export { toAnalyticsDigest } from '@tropis/sdk/realtime';
export type { OnlineUsers, RealtimeEvent } from '@tropis/sdk/realtime';

export const eventStream = createEventStream({
  baseUrl: env.VITE_API_BASE_URL,
  session: api.session,
  client,
});

export const presence = createPresence({
  url: env.VITE_WS_URL,
  session: api.session,
});
