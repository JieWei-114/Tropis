/**
 * The error catalog: every error that crosses an API boundary (REST, RPC,
 * WebSocket, SDK, helm, the Rust services) is one of these entries. Modelled
 * on Google AIP-193. The entries live in catalog.json, the one source every
 * language reads: TypeScript here, Rust in a test of each service's codes
 * (services/rust/signing/src/error.rs).
 *
 * Rules for entries:
 * - `code` is UPPER_SNAKE, stable, and never reused for a different meaning.
 *   An entry that is no longer emitted stays here marked `deprecated`, so old
 *   clients keep resolving it.
 * - `publicMessage` is safe English shown to end users and used as the RFC
 *   9457 `title`; it never contains internal details. Per-occurrence context
 *   goes in `detail`, which must be equally safe.
 * - `httpStatus` is the REST status, `rpcCode` the Connect code name (the
 *   string key of `Code` in @connectrpc/connect), `retryable` whether the
 *   same request may succeed if repeated unchanged after a backoff.
 * - `domain` names the module that owns a domain-specific code; generic codes
 *   derived from a transport status carry none.
 *
 * Problem type URIs: every code has the type
 * `https://errors.tropis.dev/<code-kebab>` (USER_NOT_FOUND ->
 * https://errors.tropis.dev/user-not-found). `about:blank` is never emitted,
 * so a client can always recover the code from `type` alone.
 *
 * RPC error details: `google.rpc.ErrorInfo { reason: code, domain: "tropis" }`
 * carries the code; `google.rpc.BadRequest` carries field violations.
 *
 * Wire conventions shared by every contract:
 * - Timestamps in REST bodies, logs and events are ISO 8601 in UTC with a
 *   trailing `Z` (2026-09-30T08:15:00.000Z). The only exception is a proto
 *   field whose contract fixes an epoch value (e.g. `int64 *_ms`).
 * - Identifiers (user ids, event ids, trace ids, api keys) are opaque
 *   strings: clients compare them for equality and never parse them.
 */

import data from './catalog.json';

/** Connect / gRPC status code names, as keys of `Code` in @connectrpc/connect. */
export const RPC_CODES = Object.freeze(data.rpcCodes);

export type RpcCodeName = keyof typeof data.rpcCodes;

export interface ErrorDefinition {
  readonly code: string;
  readonly httpStatus: number;
  readonly rpcCode: RpcCodeName;
  readonly retryable: boolean;
  readonly publicMessage: string;
  readonly domain?: string;
  /** Still resolvable, no longer emitted; `replacedBy` names the successor. */
  readonly deprecated?: boolean;
  readonly replacedBy?: string;
}

/** Every code of catalog.json, as a literal type. */
export type ErrorCode = keyof typeof data.errors;

/**
 * The entries of catalog.json, each with its code, checked when this module
 * loads: JSON carries no types, so an unknown RPC code name or a missing
 * field is refused here rather than at the first error that uses it.
 */
export const ERROR_CATALOG: {
  readonly [K in ErrorCode]: ErrorDefinition & { readonly code: K };
} = Object.freeze(
  Object.fromEntries(
    Object.entries(data.errors).map(([code, spec]) => [
      code,
      Object.freeze(checkedEntry(code, spec)),
    ]),
  ),
) as never;

function checkedEntry(code: string, spec: object): ErrorDefinition {
  const e = { code, ...spec } as ErrorDefinition;
  if (
    !Number.isInteger(e.httpStatus) ||
    !Object.hasOwn(data.rpcCodes, e.rpcCode) ||
    typeof e.retryable !== 'boolean' ||
    typeof e.publicMessage !== 'string' ||
    !e.publicMessage
  ) {
    throw new Error(`catalog.json: entry ${code} is incomplete or invalid`);
  }
  return e;
}

/** `domain` of every google.rpc.ErrorInfo this system emits. */
export const ERROR_DOMAIN = data.domain;

/** Prefix of every problem `type` URI. */
export const ERROR_TYPE_BASE_URI = data.typeBaseUri;

/** Media type of RFC 9457 error bodies. */
export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** Generic code for a transport status, used when the thrower named none. */
const GENERIC_BY_HTTP_STATUS: Readonly<Record<number, ErrorCode>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE',
  429: 'RATE_LIMITED',
  499: 'CANCELLED',
  500: 'INTERNAL',
  501: 'NOT_IMPLEMENTED',
  502: 'BAD_GATEWAY',
  503: 'SERVICE_UNAVAILABLE',
  504: 'GATEWAY_TIMEOUT',
};

const GENERIC_BY_RPC_CODE: Readonly<Record<RpcCodeName, ErrorCode>> = {
  Canceled: 'CANCELLED',
  Unknown: 'INTERNAL',
  InvalidArgument: 'BAD_REQUEST',
  DeadlineExceeded: 'GATEWAY_TIMEOUT',
  NotFound: 'NOT_FOUND',
  AlreadyExists: 'CONFLICT',
  PermissionDenied: 'FORBIDDEN',
  ResourceExhausted: 'RATE_LIMITED',
  FailedPrecondition: 'FAILED_PRECONDITION',
  Aborted: 'ABORTED',
  OutOfRange: 'BAD_REQUEST',
  Unimplemented: 'NOT_IMPLEMENTED',
  Internal: 'INTERNAL',
  Unavailable: 'SERVICE_UNAVAILABLE',
  DataLoss: 'INTERNAL',
  Unauthenticated: 'UNAUTHORIZED',
};

export function isErrorCode(value: unknown): value is ErrorCode {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(ERROR_CATALOG, value)
  );
}

export function getErrorDefinition(code: ErrorCode): ErrorDefinition {
  return ERROR_CATALOG[code];
}

/**
 * Generic code for an HTTP status: the exact entry when one exists, else
 * BAD_REQUEST for any other 4xx and INTERNAL for anything else.
 */
export function errorCodeForHttpStatus(status: number): ErrorCode {
  const exact = GENERIC_BY_HTTP_STATUS[status];
  if (exact) return exact;
  return status >= 400 && status < 500 ? 'BAD_REQUEST' : 'INTERNAL';
}

/** Generic code for a Connect code, by name or by number. */
export function errorCodeForRpcCode(rpc: RpcCodeName | number): ErrorCode {
  const name = typeof rpc === 'number' ? rpcCodeName(rpc) : rpc;
  return name ? GENERIC_BY_RPC_CODE[name] : 'INTERNAL';
}

export function rpcCodeName(value: number): RpcCodeName | undefined {
  return (Object.keys(RPC_CODES) as RpcCodeName[]).find(
    (k) => RPC_CODES[k] === value,
  );
}

export function rpcCodeNumber(name: RpcCodeName): number {
  return RPC_CODES[name];
}

/** `USER_NOT_FOUND` -> `https://errors.tropis.dev/user-not-found`. */
export function errorTypeUri(code: ErrorCode): string {
  return `${ERROR_TYPE_BASE_URI}${code.toLowerCase().replace(/_/g, '-')}`;
}

/** Inverse of errorTypeUri; undefined for a URI outside the catalog. */
export function errorCodeFromTypeUri(uri: string): ErrorCode | undefined {
  if (!uri.startsWith(ERROR_TYPE_BASE_URI)) return undefined;
  const code = uri
    .slice(ERROR_TYPE_BASE_URI.length)
    .toUpperCase()
    .replace(/-/g, '_');
  return isErrorCode(code) ? code : undefined;
}

/** Every catalog entry, in declaration order. */
export function listErrorDefinitions(): ErrorDefinition[] {
  return Object.values(ERROR_CATALOG);
}
