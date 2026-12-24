/**
 * @tropis/sdk/realtime — what stays open while someone is signed in: the
 * event stream (one way, resumable) and presence (both ways). An entry point
 * of its own, so an app that shows nothing live does not ship Socket.IO.
 */
export {
  createEventStream,
  type EventStream,
  type EventStreamOptions,
} from './event-stream';
export {
  createPresence,
  type OnlineUsers,
  type Presence,
  type PresenceOptions,
} from './presence';
export { toAnalyticsDigest, type AnalyticsDigest } from './analytics-digest';
export {
  RealtimeEventSchema,
  type RealtimeEvent,
} from '../gen/realtime/v1/realtime_pb';
