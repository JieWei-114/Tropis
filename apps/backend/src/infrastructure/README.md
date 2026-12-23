# infrastructure/

The ways out: one capability per store, broker or provider (documents, cache,
kv, lock, messaging, jobs, workflow, search, objects, mail, signing, ...),
each a port (`<name>.port.ts`) and adapters behind it, chosen by its
`<NAME>_ADAPTER` setting; plus the shared driver connections.

**May import**: `kernel/`, `config/`, `gen/` and itself. Never the
transports, `common/`, business code or roles (`infrastructure-outbound-only`).
Business code imports ports, never adapters or connections (the
`business-not-into-*` rules).
