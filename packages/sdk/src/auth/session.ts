import type { SessionRefresher } from './refresh';
import type { TokenStore } from './token';

/**
 * The session of one client: its access token and how it gets a new one.
 * What opens connections of its own (@tropis/sdk/realtime) is given it, so
 * every part of a client shares one token and one refresh.
 */
export interface Session extends TokenStore {
  refresh: SessionRefresher;
}
