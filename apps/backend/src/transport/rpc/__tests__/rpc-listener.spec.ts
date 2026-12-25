import * as net from 'net';
import { RpcListener } from '../rpc-listener';

/** Every connection is routed by its first three bytes, however they come. */
describe('RpcListener', () => {
  let listener: RpcListener;
  let socket: net.Socket;

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeEach(async () => {
    listener = new RpcListener((_req, res) => res.end('served'));
    const port = await listener.listen(0, '127.0.0.1');
    socket = net.connect(port, '127.0.0.1');
    await new Promise((r) => socket.once('connect', r));
    socket.setNoDelay(true);
  });

  afterEach(async () => {
    socket.destroy();
    await listener.close();
  });

  // Reproduces the freeze: one byte and nothing more kept the process in a
  // loop, so it answered nobody again, probes included.
  it('goes on working while a connection has sent a single byte', async () => {
    socket.write('G');
    await wait(50);

    const answer = new Promise<string>((resolve) =>
      socket.once('data', (d) => resolve(d.toString())),
    );
    for (const byte of 'ET / HTTP/1.1\r\nHost: x\r\n\r\n') socket.write(byte);
    await expect(answer).resolves.toContain('served');
  });

  it('recognises an HTTP/2 preface that comes in pieces', async () => {
    const answer = new Promise<Buffer>((resolve) =>
      socket.once('data', resolve),
    );
    socket.write('P');
    await wait(20);
    socket.write('R');
    await wait(20);
    socket.write('I * HTTP/2.0\r\n\r\nSM\r\n\r\n');
    socket.write(Buffer.from([0, 0, 0, 4, 0, 0, 0, 0, 0])); // empty SETTINGS

    // The frame type of a server's first frame: SETTINGS.
    expect((await answer)[3]).toBe(4);
  });

  // A client that never finishes its request would hold a connection for good.
  it.each([
    ['headers', 'POST / HTTP/1.1\r\nHost: x\r\n'],
    ['body', 'POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 9\r\n\r\nab'],
  ])('drops an HTTP/1.1 client that never finishes its %s', async (_, sent) => {
    // Arrange
    const strict = new RpcListener(() => undefined, undefined, {
      headersTimeout: 100,
      requestTimeout: 100,
      connectionsCheckingInterval: 20,
    });
    const socket = net.connect(await strict.listen(0, '127.0.0.1'));
    const closed = new Promise((resolve) => {
      socket.once('close', () => resolve('closed'));
    });

    // Act
    socket.resume().write(sent);

    // Assert
    const outcome = await Promise.race([
      closed,
      wait(2_000).then(() => 'still open'),
    ]);
    socket.destroy();
    await strict.close();
    expect(outcome).toBe('closed');
  });
});
