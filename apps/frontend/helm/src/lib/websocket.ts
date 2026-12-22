// Thin adapter over @tropis/sdk realtime — keeps the existing connectWs()
// surface while the socket.io logic (auto-reconnect, race protection)
// lives in the SDK.
import { connectRealtime, getToken, type WsEvent } from '@tropis/sdk';
import { restoreSession } from './api';
import { env } from './env';

export type { WsEvent } from '@tropis/sdk';

/**
 * Connect to the Socket.io gateway at /ws. `onStatus`, when given, hears the
 * connection state now and on every change. Returns a cleanup function — call it on
 * unmount or logout.
 */
export function connectWs(
  onEvent: (e: WsEvent) => void,
  onStatus?: (connected: boolean) => void,
): () => void {
  // A getter, so a reconnect after a token refresh presents the new token.
  return connectRealtime(
    // restoreSession is the app's single-flight refresh, so a reconnect after
    // the token expired gets a new one instead of presenting none.
    {
      url: env.VITE_WS_URL,
      token: getToken,
      onStatus,
      refresh: restoreSession,
    },
    onEvent,
  );
}
