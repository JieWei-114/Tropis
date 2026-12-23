# foundation/

The modules every product needs: what accounts sign in with (`identity/`),
signing in and sessions (`auth/`), partner API keys (`api-keys/`), users
(`user/`, with its read models in `user-directory/`), onboarding, tenants,
notifications, health, and the platform's own operation (`ops/`: dead work and
the stack report). Formerly `modules/`.

Each unit follows the module anatomy in docs/project-structure.md:
transports (`controllers/`, `gateways/`, `processors/`) → `services/` →
`repositories/` → `schemas/`, checked by `no-upward-layer-imports`,
`storage-not-into-services` and `services-not-into-schemas`. Another unit
reaches it only through its `*.module.ts`, `services/`, `constants/`,
`interfaces/` and `dto/` (`units-use-public-surface`).

**May import**: every lower layer. Never `features/` (`modules-not-into-features`).
