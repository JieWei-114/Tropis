# kernel/

What everything else in the backend stands on: the tenant context
(`tenant/`), the keyspace that names every cache, lock and queue key
(`keyspace/`), the error catalog types (`errors/`), logging, metrics,
tracing propagation and redaction (`observability/`), the credential ports
(`auth/`), page tokens (`pagination/`), the circuit breaker and small utilities.

**May import**: nothing else in `src/` (`kernel-depends-on-nothing`), only
packages. Everything may import kernel.

**Belongs here**: code every layer needs that knows nothing of a transport,
a store or a business rule. A piece that needs a driver goes to
`infrastructure/`; one that needs a request goes to `transport/`.
