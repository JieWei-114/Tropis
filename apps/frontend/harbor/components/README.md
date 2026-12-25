# components/

Shared **presentational** components for the public site (the language link,
the pictures). Pure — they receive everything via props and import nothing from
`app/`, `features/`, or `lib/`.

A component that needs data, config, or feature logic belongs in a `features/`
folder instead. Enforced by `.dependency-cruiser.cjs` (`pnpm lint:arch`).

Put design primitives under `components/ui/`.
