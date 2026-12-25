# features/

One folder per domain feature of the public site (`status/`,
`changelog/`, `poll/`, `telemetry/`) — the Next mirror of a backend module and of helm's `features/`.

Rules (enforced by `.dependency-cruiser.cjs`, `pnpm lint:arch`):

- **Public surface via `index.ts` barrel** — everything outside the feature
  imports it through `features/<name>/index.ts`; internals are private.
- **No cross-feature imports** — independent verticals. Shared UI → `components/`;
  shared logic/config → `lib/`.
- **One-way flow** — `app/` routes compose features; features never import `app/`.

A feature holds its route-specific components, its types, and in `server/` what
runs on the server only: its calls to the backend, to GitHub, and with the
server side of `@tropis/sdk`, which signs with a secret. Addresses and keys come
from `lib/site.ts`.
