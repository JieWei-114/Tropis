# common/

Cross-cutting services that need infrastructure but are not a business unit:
the audit trail (`audit/`: the RPC and HTTP pipelines record entries through
the outbox, and `AuditProcessor` in the worker writes them to ClickHouse).

**May import**: `kernel/`, `infrastructure/` (ports), `config/`. Never business
code. A piece with no infrastructure need belongs in `kernel/`; one that
handles requests, in `transport/`.
