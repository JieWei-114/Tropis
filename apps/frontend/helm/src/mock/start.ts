/**
 * `pnpm dev:mock`: puts the mock backend (@tropis/sdk/mock) where the network
 * is, before the app's own script runs. Sign in as admin@, editor@, viewer@
 * or member@example.com with Password123!, or as operator@example.com, who runs
 * the platform, and owner@example.com, who is an admin as well.
 *
 * In the URL of the first load: `?mock-push=0` stops the pushed events,
 * `?mock-latency=800` slows every answer, to see the loading states, and
 * `?mock-events=20000&mock-users=2000` makes more of everything.
 * `?mock-graph=0` switches the membership graph off, as a server may have it.
 * `?mock-failures=0` has nothing that failed, `?mock-broker=kafka` a broker
 * that cannot list it, and `?mock-olap=0` no store for the audit log.
 * `?mock-too-old=1` refuses this version of the console, as a server would
 * that no longer works with it.
 */
import { createMockBackend } from '@tropis/sdk/mock';
import { MockSocket } from './socket';

const params = new URLSearchParams(window.location.search);
const backend = createMockBackend({
  storage: window.sessionStorage,
  pushEveryMs: Number(params.get('mock-push') ?? 3_000),
  events: Number(params.get('mock-events') ?? 400),
  users: Number(params.get('mock-users') ?? 137),
  latencyMs: Number(params.get('mock-latency') ?? 0),
  graph: params.get('mock-graph') !== '0',
  failures: params.get('mock-failures') !== '0',
  broker: params.get('mock-broker') === 'kafka' ? 'kafka' : 'pulsar',
  olap: params.get('mock-olap') !== '0',
});

const network = window.fetch.bind(window);
window.fetch = (input, init) => {
  const request = new Request(input, init);
  if (params.has('mock-too-old') && backend.handle(request.clone())) {
    return Promise.resolve(new Response(null, { status: 426 }));
  }
  return backend.handle(request) ?? network(input, init);
};
navigator.sendBeacon = () => true;

window.WebSocket = new Proxy(window.WebSocket, {
  construct: (Real, args: [string | URL, (string | string[])?]) =>
    String(args[0]).includes('/socket.io/')
      ? new MockSocket()
      : new Real(...args),
});
