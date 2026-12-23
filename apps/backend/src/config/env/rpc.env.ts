import * as Joi from 'joi';

/** The RPC listeners. */
export const rpcEnv = {
  // Unary RPCs one listener runs at once; the next call answers UNAVAILABLE
  // at once (load shedding) instead of queueing for the datastore pools.
  // Keep it at or below what MONGODB_MAX_POOL_SIZE and the other pools can
  // serve before their checkout timeouts.
  RPC_MAX_IN_FLIGHT: Joi.number().integer().min(1).default(256),
  // RPC streams (health Watch, reflection; anonymous on the public listener):
  // how many one listener and one client address hold open, and how long one
  // lives before the server ends it and the client reopens it. Raise the
  // per-address cap if a mesh or load balancer watches health from few
  // addresses. Defaults: STREAM_DEFAULTS (admission.interceptor.ts).
  RPC_MAX_STREAMS: Joi.number().integer().min(1).default(1024),
  RPC_MAX_STREAMS_PER_ADDRESS: Joi.number().integer().min(1).default(32),
  RPC_STREAM_MAX_LIFETIME_MS: Joi.number()
    .integer()
    .min(1000)
    .default(15 * 60_000),
  // gRPC server reflection (grpcurl/grpcui schema discovery). Reflection
  // reveals the full API schema — auto-on outside production, explicit
  // opt-in (GRPC_REFLECTION=true) required in production. Gating rationale:
  // config/grpc-reflection.ts.
  GRPC_REFLECTION: Joi.boolean().default(false),
} satisfies Joi.SchemaMap;
