/**
 * The presence server's side of a Socket.IO connection, as far as the console
 * uses it: it opens, joins /ws and hears that some people are online. The
 * digits are packet types of Engine.IO (0 open, 4 message) and Socket.IO
 * (0 connect, 2 event).
 */
export class MockSocket extends EventTarget {
  static readonly OPEN = 1;
  readyState = 0;
  binaryType = 'blob';
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;

  constructor() {
    super();
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
      const day = 24 * 60 * 60 * 1000; // no ping: nothing here goes away
      this.says('0', {
        sid: 'mock',
        upgrades: [],
        pingInterval: day,
        pingTimeout: day,
        maxPayload: 1e6,
      });
    });
  }

  send(packet: string): void {
    if (!packet.startsWith('40/ws,')) return;
    this.says('40/ws,', { sid: 'mock-ws' });
    const online = [1, 2, 6, 9].map((n, i) => ({
      userId: `user-${String(n).padStart(6, '0')}`,
      state: i % 3 === 2 ? 'PRESENCE_STATE_AWAY' : 'PRESENCE_STATE_ACTIVE',
    }));
    this.says('42/ws,', ['presence', { snapshot: true, users: online }]);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  private says(type: string, body: unknown): void {
    setTimeout(() => this.onmessage?.({ data: type + JSON.stringify(body) }));
  }
}
