import type { DescMethod } from '@bufbuild/protobuf';
import {
  Code,
  ConnectError,
  type Interceptor,
  type StreamRequest,
  type StreamResponse,
  type UnaryResponse,
} from '@connectrpc/connect';
import { AppError } from '../../../kernel/errors';
import { createLogger } from '../../../kernel/observability/logger';
import {
  rpcInFlightGauge,
  rpcOpenStreamsGauge,
} from '../../../kernel/observability/metrics';
import { clientAddress } from '../rpc-authz.service';
import type { RpcTier } from '../rpc-service.decorator';

/** Longest a unary call may run, whatever deadline the client sent (or none). */
export const RPC_DEADLINE_CAP_MS = 10_000;
/** Stream limits when the server options name none (env defaults match). */
export const STREAM_DEFAULTS = {
  maxStreams: 1024,
  maxStreamsPerAddress: 32,
  streamLifetimeMs: 15 * 60_000,
} as const;
/** Shed calls are logged at most this often, with the count since the last line. */
const SHED_LOG_INTERVAL_MS = 1_000;

const logger = createLogger('rpc');

export interface AdmissionOptions {
  tier: RpcTier;
  /** Unary calls one listener runs at once; the next answers UNAVAILABLE. */
  maxInFlight: number;
  deadlineCapMs?: number;
  /** Unary methods outside admission control: health and reflection. */
  exempt: (method: DescMethod) => boolean;
  /** Streams one listener holds open at once (RPC_MAX_STREAMS). */
  maxStreams: number;
  /** Streams one client address holds open at once (RPC_MAX_STREAMS_PER_ADDRESS). */
  maxStreamsPerAddress: number;
  /** A stream is closed after this long; the client reopens it (RPC_STREAM_MAX_LIFETIME_MS). */
  streamLifetimeMs: number;
}

/**
 * Admission control for unary calls, outermost after tracing and error
 * mapping:
 *
 * - load shedding: past `maxInFlight` calls on this listener a new call
 *   answers UNAVAILABLE (retryable) at once, instead of queueing behind the
 *   database pool until every caller times out;
 * - a server deadline: the call's AbortSignal (the handler's `ctx.signal`)
 *   aborts at the client's deadline (grpc-timeout / connect-timeout-ms) or
 *   after RPC_DEADLINE_CAP_MS, whichever is first, and the caller gets
 *   DEADLINE_EXCEEDED then, not whenever the handler returns.
 *
 * A handler that ignores the signal keeps running after the deadline answer;
 * its slot is freed only when it settles, so the cap bounds real work, not
 * answered calls. Health Check and reflection bypass it, so a saturated pod
 * still answers its probes.
 *
 * Streams (health Watch, reflection, WatchOnboarding) are not unary calls and hold a
 * connection until one side ends them, so they get limits of their own
 * (admitStream): how many one listener and one client address hold open,
 * and how long one lives. Without them anyone could open Watch streams on
 * the public listener, without a token, until the pod ran out of memory or
 * file descriptors. The lifetime also bounds how long a stream outlives the
 * credentials it was opened with.
 */
export function admissionInterceptor(options: AdmissionOptions): Interceptor {
  const capMs = options.deadlineCapMs ?? RPC_DEADLINE_CAP_MS;
  const gauge = rpcInFlightGauge().labels(options.tier);
  let inFlight = 0;
  let shed = 0;
  let lastShedLog = 0;
  const admitStream = streamAdmission(options);
  return (next) => async (req) => {
    if (req.stream) return admitStream(next, req);
    if (options.exempt(req.method)) return next(req);
    if (inFlight >= options.maxInFlight) {
      shed++;
      const now = Date.now();
      if (now - lastShedLog >= SHED_LOG_INTERVAL_MS) {
        logger.warn('load-shed', 'RPC listener at capacity; shedding calls', {
          'rpc.tier': options.tier,
          'rpc.max_in_flight': options.maxInFlight,
          'rpc.shed_count': shed,
        });
        lastShedLog = now;
        shed = 0;
      }
      throw new AppError('SERVICE_UNAVAILABLE', {
        detail: 'The server is at capacity; retry with backoff',
      });
    }

    const deadline = new AbortController();
    const timer = setTimeout(
      () =>
        deadline.abort(
          new ConnectError(
            `the server deadline of ${capMs} ms passed`,
            Code.DeadlineExceeded,
          ),
        ),
      capMs,
    );
    const signal = AbortSignal.any([req.signal, deadline.signal]);
    inFlight++;
    gauge.inc();
    const release = () => {
      clearTimeout(timer);
      inFlight--;
      gauge.dec();
    };
    const work = next({ ...req, signal });
    work.then(release, release);
    return untilAborted(work, signal);
  };
}

/**
 * Stream admission (see admissionInterceptor): a stream past the listener's
 * cap answers UNAVAILABLE (retry with backoff), one past its address's cap
 * RATE_LIMITED; an admitted stream's signal aborts at the lifetime, which ends
 * a Watch cleanly, and its slot is freed when the response stream finishes.
 */
function streamAdmission(options: AdmissionOptions) {
  const gauge = rpcOpenStreamsGauge().labels(options.tier);
  const perAddress = new Map<string, number>();
  let open = 0;
  let refused = 0;
  let lastRefusedLog = 0;
  return async (
    next: (req: StreamRequest) => Promise<StreamResponse | UnaryResponse>,
    req: StreamRequest,
  ): Promise<StreamResponse | UnaryResponse> => {
    const address = clientAddress(req.header, req.contextValues);
    const fromAddress = perAddress.get(address) ?? 0;
    const listenerFull = open >= options.maxStreams;
    if (listenerFull || fromAddress >= options.maxStreamsPerAddress) {
      refused++;
      const now = Date.now();
      if (now - lastRefusedLog >= SHED_LOG_INTERVAL_MS) {
        logger.warn('stream-refused', 'RPC stream refused at its cap', {
          'rpc.tier': options.tier,
          'rpc.method': req.method.name,
          'rpc.stream_cap': listenerFull ? 'listener' : 'address',
          'rpc.open_streams': open,
          'rpc.refused_count': refused,
        });
        lastRefusedLog = now;
        refused = 0;
      }
      throw listenerFull
        ? new AppError('SERVICE_UNAVAILABLE', {
            detail:
              'The server holds its maximum of open streams; retry with backoff',
          })
        : new AppError('RATE_LIMITED', {
            detail: 'This client holds its maximum of open streams',
            metadata: { retryAfterSeconds: '1' },
          });
    }

    const lifetime = new AbortController();
    const timer = setTimeout(() => lifetime.abort(), options.streamLifetimeMs);
    open++;
    perAddress.set(address, fromAddress + 1);
    gauge.inc();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      open--;
      const left = (perAddress.get(address) ?? 1) - 1;
      if (left > 0) perAddress.set(address, left);
      else perAddress.delete(address);
      gauge.dec();
    };
    try {
      const res = await next({
        ...req,
        signal: AbortSignal.any([req.signal, lifetime.signal]),
      });
      if (!res.stream) {
        release();
        return res;
      }
      return { ...res, message: releasedWhenDone(res.message, release) };
    } catch (err) {
      release();
      throw err;
    }
  };
}

/** The response messages, calling `release` once they end, fail or are dropped. */
async function* releasedWhenDone<T>(
  messages: AsyncIterable<T>,
  release: () => void,
): AsyncIterable<T> {
  try {
    yield* messages;
  } finally {
    release();
  }
}

/** `work`, or a rejection with the abort reason when `signal` aborts first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal.reason));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal.reason));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: Error) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Every deadline, the client's and ours, and an HTTP/2 reset arrive as a
 * ConnectError and are kept. Without one the caller hung up: over HTTP/1.1 a
 * closed connection gives no reason. That is Canceled, not a timeout, which
 * the canary counts as a failure of ours.
 */
function abortError(reason: unknown): ConnectError {
  return reason instanceof ConnectError
    ? reason
    : new ConnectError('the caller hung up', Code.Canceled);
}
