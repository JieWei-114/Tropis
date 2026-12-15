import { AppError } from '../../common/errors/app-error';
import { isPermanentFailure } from './permanent-failure';

/**
 * Thrown (or used as a cause) by an adapter when its backing service cannot
 * be reached: connection refused or lost, a timeout, the broker not ready.
 * Nothing is wrong with the work itself; the same call succeeds once the
 * service is back, so callers retry it without spending a retry budget.
 */
export class CapabilityUnavailableError extends Error {
  constructor(
    readonly capability: string,
    options?: { cause?: unknown },
  ) {
    const cause = options?.cause;
    const detail =
      cause instanceof Error
        ? cause.message
        : typeof cause === 'string'
          ? cause
          : '';
    super(
      detail
        ? `Capability '${capability}' is unavailable: ${detail}`
        : `Capability '${capability}' is unavailable`,
      options,
    );
    this.name = 'CapabilityUnavailableError';
  }
}

/**
 * Why a unit of work failed, as far as a retry loop is concerned:
 *
 * - `infra`: a dependency is unreachable. Retrying the same work succeeds
 *   once it is back, so retry without counting the attempt, and pause the
 *   loop rather than fail everything behind it.
 * - `permanent`: the work itself is wrong (malformed input, rejected by
 *   validation). Retrying changes nothing; dead-letter it at once.
 * - `transient`: anything else. Retry with a bounded budget, then
 *   dead-letter.
 */
export type FailureClass = 'infra' | 'permanent' | 'transient';

/** Node socket errors raised when a peer is unreachable or goes away. */
const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  // neo4j-driver
  'ServiceUnavailable',
  'SessionExpired',
]);

/**
 * Error class names the datastore drivers give an unreachable server or a
 * pool that cannot hand out a connection. Matched by name, so the
 * classification needs no driver import.
 */
const NETWORK_ERROR_NAMES = new Set([
  'CapabilityUnavailableError',
  'CircuitBreakerOpenError',
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoServerSelectionError',
  'MongoNotConnectedError',
  'MongoPoolClearedError',
  'MongoWaitQueueTimeoutError',
  'MaxRetriesPerRequestError',
  'ConnectionError',
  'NoLivingConnectionsError',
  'TimeoutError',
  'KafkaJSConnectionError',
  'KafkaJSRequestTimeoutError',
  'KafkaJSNumberOfRetriesExceeded',
]);

/** Catalog codes that say a dependency, not the request, failed. */
const UNAVAILABLE_STATUSES = new Set([503, 504]);

const MAX_CAUSE_DEPTH = 5;

function causes(err: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = err;
  for (let i = 0; i < MAX_CAUSE_DEPTH && current; i += 1) {
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
}

function isInfraLink(err: unknown): boolean {
  if (err instanceof CapabilityUnavailableError) return true;
  if (err instanceof AppError) return UNAVAILABLE_STATUSES.has(err.httpStatus);
  if (typeof err !== 'object' || err === null) return false;
  const { code, name, message } = err as {
    code?: unknown;
    name?: unknown;
    message?: unknown;
  };
  if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) return true;
  if (typeof name === 'string' && NETWORK_ERROR_NAMES.has(name)) return true;
  // ioredis rejects commands on a dropped connection with this exact text.
  return message === 'Connection is closed.';
}

/** Whether `err`, or an error it wraps, says a dependency is unreachable. */
export function isInfraFailure(err: unknown): boolean {
  return causes(err).some(isInfraLink);
}

/** The retry class of `err` (see FailureClass). */
export function classifyFailure(err: unknown): FailureClass {
  if (isInfraFailure(err)) return 'infra';
  if (causes(err).some(isPermanentFailure)) return 'permanent';
  return 'transient';
}
