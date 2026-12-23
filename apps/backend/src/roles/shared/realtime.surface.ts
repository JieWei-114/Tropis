import { RealtimeConnections } from '../../transport/realtime/services/realtime-connections.service';
import type { Surface } from './bootstrap';

/**
 * The event stream and the presence socket, served on the HTTP listener
 * (httpSurface opens it). This one is there for shutdown: their connections
 * never end by themselves, so they are ended here and the HTTP server can
 * finish draining.
 */
export const realtimeSurface: Surface = (app, listening) => {
  listening.eventsPath = '/api/realtime/events';
  listening.websocketPath = '/ws';
  const connections = app.get(RealtimeConnections, { strict: false });
  return Promise.resolve(() => Promise.resolve(connections.closeAll()));
};
