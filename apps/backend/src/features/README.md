# features/

Product features, each removable on its own (analytics, tracking, points, metrics export,
membership graph). Same unit anatomy and public-surface rule as `foundation/`.

**May import**: every lower layer and `foundation/` (its public surface).
Never another feature (`no-cross-feature-imports`).
