import {
  Code,
  ConnectError,
  createClient,
  type ConnectRouter,
  type HandlerContext,
} from '@connectrpc/connect';
import {
  connectNodeAdapter,
  createConnectTransport,
} from '@connectrpc/connect-node';
import { register } from 'prom-client';
import {
  RPC_IN_FLIGHT_METRIC,
  RPC_OPEN_STREAMS_METRIC,
} from '../../../kernel/observability/metrics';
import {
  Health,
  HealthCheckResponse_ServingStatus as ServingStatus,
} from '../../../gen/grpc/health/v1/health_pb';
import { HealthService } from '../../../gen/health/v1/health_pb';
import {
  admissionInterceptor,
  STREAM_DEFAULTS,
} from '../interceptors/admission.interceptor';
import { AppError } from '../../../kernel/errors';
import { errorsInterceptor } from '../interceptors/errors.interceptor';
import { RpcListener } from '../rpc-listener';
import type { RpcRequestHandler } from '../rpc-cors';

const DEADLINE_CAP_MS = 300;
const SLOW_MS = 1_000;

/**
 * Admission control over the wire: the server answers at the deadline
 * (the client's or its own cap) rather than whenever the handler returns,
 * and sheds calls past the in-flight cap with UNAVAILABLE.
 */
describe('admissionInterceptor', () => {
  let listener: RpcListener;
  let port: number;
  let release: (() => void) | undefined;
  const aborted: boolean[] = [];
  const failures: Code[] = [];

  const impl = {
    async check(_req: unknown, ctx: HandlerContext) {
      switch (ctx.requestHeader.get('x-case')) {
        case 'slow':
          // Ignores the signal (records it only), as a handler stuck in a
          // driver call would: the answer must still come at the deadline.
          ctx.signal.addEventListener('abort', () => aborted.push(true));
          await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
          return { status: 'late' };
        case 'held':
          await new Promise<void>((resolve) => (release = resolve));
          return { status: 'released' };
        default:
          return { status: 'ok' };
      }
    },
  };

  beforeAll(async () => {
    const handler = connectNodeAdapter({
      routes: (router: ConnectRouter) => router.service(HealthService, impl),
      interceptors: [
        // What the log, the metrics and the trace see of a failed call.
        (next) => (req) =>
          next(req).catch((err: unknown) => {
            failures.push(ConnectError.from(err).code);
            throw err;
          }),
        errorsInterceptor,
        admissionInterceptor({
          tier: 'public',
          maxInFlight: 1,
          deadlineCapMs: DEADLINE_CAP_MS,
          exempt: () => false,
          ...STREAM_DEFAULTS,
        }),
      ],
    }) as RpcRequestHandler;
    listener = new RpcListener(handler);
    port = await listener.listen(0, '127.0.0.1');
  });

  afterAll(() => listener.close());

  const inFlight = async () =>
    (await register.getSingleMetric(RPC_IN_FLIGHT_METRIC)!.get()).values[0]
      ?.value ?? 0;

  beforeEach(() => {
    aborted.length = 0;
    failures.length = 0;
  });

  // A handler that ignored its deadline still holds its slot until it
  // settles, so the cap bounds real work; wait for it between tests.
  afterEach(async () => {
    while ((await inFlight()) > 0) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  const client = () =>
    createClient(
      HealthService,
      createConnectTransport({
        baseUrl: `http://127.0.0.1:${port}`,
        httpVersion: '1.1',
      }),
    );

  /** A Connect unary call over plain fetch, so only the server enforces time. */
  const rawCall = async (headers: Record<string, string>) => {
    const started = Date.now();
    const res = await fetch(
      `http://127.0.0.1:${port}/${HealthService.typeName}/Check`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: '{}',
      },
    );
    const body = (await res.json()) as { code?: string };
    return { elapsed: Date.now() - started, status: res.status, body };
  };

  it("answers DEADLINE_EXCEEDED at the client's deadline and aborts the handler signal", async () => {
    const res = await rawCall({
      'x-case': 'slow',
      'connect-timeout-ms': '100',
    });
    expect(res.body.code).toBe('deadline_exceeded');
    expect(res.elapsed).toBeLessThan(DEADLINE_CAP_MS);
    expect(aborted).toEqual([true]);
  });

  it('caps a call with no client deadline at the server deadline', async () => {
    const res = await rawCall({ 'x-case': 'slow' });
    expect(res.body.code).toBe('deadline_exceeded');
    expect(res.elapsed).toBeGreaterThanOrEqual(DEADLINE_CAP_MS - 20);
    expect(res.elapsed).toBeLessThan(SLOW_MS);
    expect(aborted).toEqual([true]);
  });

  it('records a caller that hangs up as canceled, not as a server timeout', async () => {
    // Arrange: a browser that leaves the page while its call runs.
    const page = new AbortController();
    const call = fetch(
      `http://127.0.0.1:${port}/${HealthService.typeName}/Check`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-case': 'slow' },
        body: '{}',
        signal: page.signal,
      },
    );
    while ((await inFlight()) === 0) {
      await new Promise((r) => setTimeout(r, 5));
    }

    // Act
    page.abort();
    await expect(call).rejects.toThrow();
    while (failures.length === 0) {
      await new Promise((r) => setTimeout(r, 5));
    }

    // Assert
    expect(failures).toEqual([Code.Canceled]);
    expect(aborted).toEqual([true]);
  });

  it('sheds a call past the in-flight cap with UNAVAILABLE, and admits again once a slot frees', async () => {
    const held = client().check({}, { headers: { 'x-case': 'held' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(await inFlight()).toBe(1);

    const shed = await client()
      .check({})
      .catch((e: unknown) => ConnectError.from(e));
    expect((shed as ConnectError).code).toBe(Code.Unavailable);

    release?.();
    await expect(held).resolves.toMatchObject({ status: 'released' });
    await expect(client().check({})).resolves.toMatchObject({ status: 'ok' });
  });
});

/**
 * Stream admission over the wire: health Watch is a server stream any client
 * opens without a token on the public listener.
 */
describe('admissionInterceptor: streams', () => {
  const LIFETIME_MS = 300;
  let listener: RpcListener;
  let port: number;

  const impl = {
    check: () => ({ status: ServingStatus.SERVING }),
    async *watch(_req: unknown, ctx: HandlerContext) {
      yield { status: ServingStatus.SERVING };
      const failure = ctx.requestHeader.get('x-fail');
      if (failure === 'domain') throw new AppError('USER_NOT_FOUND');
      if (failure === 'bug') throw new Error('secret internals');
      await new Promise<void>((resolve) => {
        if (ctx.signal.aborted) resolve();
        ctx.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  };

  beforeAll(async () => {
    const handler = connectNodeAdapter({
      routes: (router: ConnectRouter) => router.service(Health, impl),
      interceptors: [
        errorsInterceptor,
        admissionInterceptor({
          tier: 'internal',
          maxInFlight: 8,
          exempt: () => true,
          maxStreams: 3,
          maxStreamsPerAddress: 2,
          streamLifetimeMs: LIFETIME_MS,
        }),
      ],
    }) as RpcRequestHandler;
    listener = new RpcListener(handler);
    port = await listener.listen(0, '127.0.0.1');
  });

  afterAll(() => listener.close());

  const openStreams = async () =>
    (
      await register.getSingleMetric(RPC_OPEN_STREAMS_METRIC)!.get()
    ).values.find((v) => v.labels.tier === 'internal')?.value ?? 0;

  // Every test ends with its streams closed by the lifetime.
  afterEach(async () => {
    while ((await openStreams()) > 0) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  /** Opens a Watch from `address`; resolves once its first message came. */
  const watch = async (address: string, fail = '') => {
    const transport = createConnectTransport({
      baseUrl: `http://127.0.0.1:${port}`,
      httpVersion: '1.1',
    });
    const it = createClient(Health, transport)
      .watch({}, { headers: { 'x-forwarded-for': address, 'x-fail': fail } })
      [Symbol.asyncIterator]();
    const first = await it.next();
    const rest = (async () => {
      const seen: unknown[] = [];
      for (let m = await it.next(); !m.done; m = await it.next()) {
        seen.push(m.value);
      }
      return seen;
    })();
    return { first, rest };
  };

  const codeOf = (p: Promise<unknown>) =>
    p.then(
      () => undefined,
      (e: unknown) => ConnectError.from(e).code,
    );

  // Reproduces the gap: streams skipped admission, so one client could hold
  // any number of anonymous Watch streams open on the public listener.
  it('refuses a stream past its address cap, and admits other addresses', async () => {
    await watch('198.51.100.1');
    await watch('198.51.100.1');

    expect(await codeOf(watch('198.51.100.1'))).toBe(Code.ResourceExhausted);
    await expect(watch('198.51.100.2')).resolves.toMatchObject({
      first: { done: false },
    });
  });

  it('refuses a stream past the listener cap with UNAVAILABLE', async () => {
    await watch('203.0.113.1');
    await watch('203.0.113.2');
    await watch('203.0.113.3');

    expect(await codeOf(watch('203.0.113.4'))).toBe(Code.Unavailable);
  });

  it('ends a stream at its lifetime and frees its slot', async () => {
    const started = Date.now();
    const { rest } = await watch('192.0.2.1');

    await expect(rest).resolves.toEqual([]);

    expect(Date.now() - started).toBeGreaterThanOrEqual(LIFETIME_MS - 50);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await openStreams()).toBe(0);
  });

  // Reproduces the gap: only the opening of a stream was mapped, so what a
  // handler threw between messages reached the client as a bare UNKNOWN.
  it.each([
    ['domain', Code.NotFound],
    ['bug', Code.Internal],
  ])('maps a %s error thrown mid-stream', async (fail, code) => {
    const { first, rest } = await watch('192.0.2.7', fail);
    expect(first.done).toBe(false);
    const err = await rest.catch((e: unknown) => ConnectError.from(e));
    expect(err).toMatchObject({ code });
    expect((err as ConnectError).message).not.toContain('secret');
  });
});
