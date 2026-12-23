# common/

Cross-cutting services that need infrastructure but are not a business unit:
today the audit trail (`audit/`, written to ClickHouse by the RPC and HTTP
pipelines).

**May import**: `kernel/`, `infrastructure/` (ports), `config/`. Never business
code. A piece with no infrastructure need belongs in `kernel/`; one that
handles requests, in `transport/`.
