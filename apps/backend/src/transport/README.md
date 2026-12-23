# transport/

The ways in: every inbound request passes through here before business code
sees it.

- `rpc/`: the Connect/gRPC server, its listeners and interceptor chain
  (authentication, rate limit, tenant, audit, authorization, validation).
- `http/`: the HTTP side: guards, filters, middleware, interceptors, the
  access decorators (`@Public`, `@Authorize`, `@RequireSignature`) and the
  observability module that wires the HTTP filter and metrics.
- `realtime/`: the connections that stay open: the event stream (SSE) and
  presence (Socket.IO), and what they share (limits, expiry, re-checks).
- `pipeline/`: the steps every request runs, in one order on every
  transport, and the pieces they share (client address, rate limit).

**May import**: `kernel/`, `common/`, `infrastructure/`, `config/`, `gen/`.
Never business code (`foundation/`, `features/`; `foundation-not-into-business`):
handlers are found through Nest's discovery and DI, and what a transport
needs from the business side (a token verifier) arrives through a kernel port.

**Used by**: business controllers and gateways (the decorators), and the roles.
