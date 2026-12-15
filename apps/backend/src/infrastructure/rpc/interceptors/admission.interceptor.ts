import type { DescMethod } from '@bufbuild/protobuf';
import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { AppError } from '../../../common/errors';
import { createLogger } from '../../../common/observability/logger';
import { rpcInFlightGauge } from '../../../common/observability/metrics';
import type { RpcTier } from '../rpc-service.decorator';

/** Longest a unary call may run, whatever deadline the client sent (or none). */
export const RPC_DEADLINE_CAP_MS = 10_000;
/** Shed calls are logged at most this often, with the count since the last line. */
const SHED_LOG_INTERVAL_MS = 1_000;

const logger = createLogger('rpc');

export interface AdmissionOptions {
  tier: RpcTier;
  /** Unary calls one listener runs at once; the next answers UNAVAILABLE. */
  maxInFlight: number;
  deadlineCapMs?: number;
  /** Methods outside admission control: health and reflection. */
  exempt: (method: DescMethod) => boolean;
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
 * answered calls. Health and reflection (both streaming) bypass it, so a
 * saturated pod still answers its probes.
 */
export function admissionInterceptor(options: AdmissionOptions): Interceptor {
  const capMs = options.deadlineCapMs ?? RPC_DEADLINE_CAP_MS;
  const gauge = rpcInFlightGauge().labels(options.tier);
  let inFlight = 0;
  let shed = 0;
  let lastShedLog = 0;
  return (next) => async (req) => {
    if (req.stream || options.exempt(req.method)) return next(req);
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
 * The client's own deadline or cancellation arrives as a ConnectError
 * (DeadlineExceeded / Canceled) and is kept; anything else is our deadline.
 */
function abortError(reason: unknown): ConnectError {
  return reason instanceof ConnectError
    ? reason
    : new ConnectError('the operation timed out', Code.DeadlineExceeded);
}
