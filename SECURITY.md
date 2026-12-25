# Security Policy

## Supported versions

Only the latest release (highest `v*` tag) and the `master` branch receive security fixes.

## Reporting a vulnerability

**Please do not open public GitHub issues for security vulnerabilities.**

Use GitHub's **private vulnerability reporting**: "Report a vulnerability" under the Security tab of this repository opens a private security advisory.

Please include: affected component/file, reproduction steps or PoC, impact assessment, and any suggested fix.

## What to expect

- **Acknowledgement** within 72 hours.
- **Triage & severity assessment** within 7 days.
- A fix or mitigation plan communicated to you before public disclosure; we aim to release fixes for critical issues within 30 days.
- Credit in the release notes if you'd like it (or anonymity if you prefer).

## Scope notes

- Secrets committed under `infra/` (e.g. `infra/k8s/overlays/dev/secret.yaml`) are **development placeholders**, not live credentials; a production backend refuses to start with them — still, report anything that looks real.
- Vulnerabilities in third-party dependencies should also be reported upstream; we track them via Dependabot, `pnpm audit`, cargo-deny (Rust), osv-scanner (the Flink job) and Trivy (images).

Thank you for helping keep the project and its users safe.
