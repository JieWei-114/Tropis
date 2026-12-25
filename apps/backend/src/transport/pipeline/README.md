# transport/pipeline/

The steps every inbound request goes through, whichever transport carries it,
and the pieces the transports share to run them. One order everywhere:

| Step                          | HTTP                                        | RPC                                                                   | Presence handshake                  |
| ----------------------------- | ------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------- |
| Oldest client version         | `ClientVersionMiddleware`                   | `clientVersionInterceptor`                                            | —                                   |
| Client address                | `req.ips` (trust proxy 1)                   | `clientAddress()`                                                     | `clientAddressOf()`                 |
| Rate limit by address         | `ThrottlerBehindProxyGuard`                 | `rateLimitInterceptor('ip')`                                          | `RateLimitGate`, `default` throttle |
| Authentication                | `JwtAuthGuard`                              | authentication interceptor                                            | `TokenVerifier`                     |
| Rate limit by user and tenant | `PrincipalQuotaGuard`                       | `rateLimitInterceptor('user')`                                        | —                                   |
| Human check                   | —                                           | `humanCheckInterceptor` (`@RequireHumanCheck`), before authentication | —                                   |
| Tenant scope                  | `TenantMiddleware`, `HttpTenantInterceptor` | tenant interceptor                                                    | the token's tenant                  |
| Authorization (policy)        | `AuthorizeGuard`                            | authorization interceptor                                             | `realtime:subscribe`                |
| Audit                         | `AuditInterceptor` (`@Audited`)             | audit interceptor (`@Audited`)                                        | every handshake, `realtime.connect` |

Shared here:

- `client-address.ts`: the right-most X-Forwarded-For hop, the one the
  gateway appended; the RPC and presence transports count by it.
- `client-version.ts`: an app older than `MIN_CLIENT_VERSIONS` answers
  `CLIENT_TOO_OLD`, on which it asks its user to update.
- `rate-limit.ts`: `RateLimitGate`, the counter step with its two rules:
  over the limit answers `RATE_LIMITED` with `retryAfterSeconds`, and an
  unavailable store lets the request through (logged once per outage).
- `quotas.ts`: what a tenant and an API key may use (`RATE_LIMIT_TENANT`,
  `RATE_LIMIT_API_KEY`); one tenant counter over every transport.

The event stream is an HTTP route, so it runs the HTTP column; `/api/realtime`
is also counted and audited as a connection (`realtime.connect`).

HTTP keeps Nest's own guards and interceptors (the throttler guard counts the
same way, with the same limits from `http/guards/throttle-limits.ts`).

**May import**: `kernel/`, `infrastructure/` (ports only), `config/`.
**Used by**: `http/guards/`, `rpc/`, `realtime/`.
