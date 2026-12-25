# Web Quality — SEO, Performance, Accessibility, Best Practices, PWA

How the frontend gets discovered, ranks, and passes an audit — organised by the
**Lighthouse** audit categories plus PWA.

> **The frontend is split by audience** (see [architecture.md](architecture.md)):
>
> - **harbor** (`apps/frontend/harbor/`) — the **public** site. Next.js App Router,
>   **SSR/SSG**, full SEO. This is where discoverability lives.
> - **helm (the console)** (`apps/frontend/helm/`) — the **logged-in console**. React + Vite
>   **CSR SPA**, kept out of search indexes. Behind auth, so it carries no SEO value by design;
>   it still owns Performance / a11y / Best Practices / PWA (below).
>
> This split is how the project gets full SEO without server-rendering the
> dashboard: SEO-critical pages are server-rendered in harbor; the admin stays
> a static SPA. helm calls the backend from the browser through `@tropis/sdk`;
> harbor's server asks it, so a visitor's browser talks to harbor only, and to
> the telemetry collector where that is on (`OTLP_BROWSER_URL`).

## SEO — harbor (public site)

harbor gets SEO the Next-native way — **server-rendered into the HTML**, so
crawlers and non-JS social scrapers see real tags without executing JS:

- **Per-page metadata** via the Next **Metadata API** — `generateMetadata()` of
  each route calls `pageMetadata` (`lib/page.ts`) for its title, description,
  canonical address and the addresses of its other languages.
  `apps/frontend/harbor/app/[locale]/layout.tsx` holds the site-wide defaults,
  `metadataBase` and the `%s · Tropis` title template, which Next does not apply
  to the home page beside it, so `pageMetadata` adds the name there.
- **Two languages** — English at `/pricing`, Chinese at `/zh/pricing`
  (`/en/pricing` redirects, so a page has one address). The texts are in
  `lib/messages/`; TypeScript refuses a text missing in one language.
- **`app/robots.ts`** and **`app/sitemap.ts`** — native, code-generated
  `robots.txt` (allow all, points at the sitemap) and `sitemap.xml`, which lists
  every page of `lib/pages.ts` in every language.
- Absolute canonical/OG URLs come from `SITE_URL` (per environment, read per
  request in `apps/frontend/harbor/lib/site.ts`; `http://localhost:4000` in dev).
  A page gives its canonical as a path and `metadataBase` completes it.
- Default social-preview image `og-default.png` (1200×630) lives in `apps/frontend/harbor/public/`;
  the tab icon is `app/icon.svg`, with `app/favicon.ico` for what reads no SVG.

Adding a page: [the checklist](#adding-a-public-page--checklist-harbor).

## SEO — helm (the console)

helm is CSR and lives behind auth, so it must not be indexed. Per-page
metadata is set with the `<Seo>` component
(`apps/frontend/helm/src/features/seo/Seo.tsx`, which writes the tags itself) — mainly to
mark routes `noindex` and to give correct titles/social previews when an admin
shares a link. Every helm page renders `<Seo … noindex />`, so a page stays
out of the index even where `public/robots.txt` is not honoured:

```tsx
import { Seo } from '../features/seo';

<Seo title="Users" noindex />;
```

It emits `<title>`, description, canonical, OG/Twitter tags, and
`robots: noindex, nofollow` when `noindex` is set; absolute URLs come from
`VITE_SITE_URL`; static fallbacks live in `index.html`, and `public/robots.txt`
disallows the whole app (`Disallow: /`). **Any page that must rank or be shared
publicly belongs in harbor, not helm** (a CSR SPA's tags are invisible to
non-JS crawlers).

## Rendering strategy (CSR / SSR / SSG) — choose per page type

These are **mutually exclusive** ways to render a page, not things to all support
at once. Pick one **per page type**.

| Strategy | What                                  | Use for                                                | SEO  | Cost                                   |
| -------- | ------------------------------------- | ------------------------------------------------------ | ---- | -------------------------------------- |
| **CSR**  | Browser runs JS to render             | Logged-in app / dashboard                              | Poor | Lowest                                 |
| **SSG**  | HTML pre-built at build time          | Landing, pricing, blog, docs                           | Good | Low — static files, CDN, no server     |
| **SSR**  | HTML rendered per request on a server | Public pages that are personalised / change constantly | Good | Higher — needs a running Node renderer |

**How this repo applies it:**

- **helm → CSR.** The console sits behind auth and carries no SEO value
  (not indexed). Ships as a static nginx image. Don't SSR it.
- **harbor → ISR and SSR (Next.js).** Every page arrives with its tags and its
  text in the raw HTML. A Next.js `standalone` Node server renders them:

  | Page            | Rendered                                    | Why                                             |
  | --------------- | ------------------------------------------- | ----------------------------------------------- |
  | `/`, `/pricing` | on the first visit, then kept in memory     | the same for everybody                          |
  | `/changelog`    | the same, again when older than ten minutes | GitHub's releases; its limit is 60 asks an hour |
  | `/status`       | for each visit, streamed as answers arrive  | a check is only worth something now             |

  Nothing rendered at build time is served: the image does not know its
  addresses yet. The cache is `cache-handler.mjs`, 200 entries per pod.
  `/status` also keeps a stream open (`/api/live`, Server-Sent Events): one
  measurement every five seconds is shared by everybody watching a pod.

Rule of thumb: **needs SEO or must render without JS → harbor. Behind login → helm.**

### Related acronyms (so they don't get conflated)

- **WPO** (Web Performance Optimization) = the **Performance** section below —
  same thing, different name.
- **SEM** (Search Engine _Marketing_) = paid ads (Google Ads). Not a code
  concern; the code only _enables_ it — build good landing pages and attribute
  the traffic with analytics.
- **ASO** (App Store Optimization) = mobile store ranking (title, keywords,
  screenshots, ratings). Handled at **submission time** for the Capacitor / Tauri
  shells — see [deployment.md](deployment.md); no app code changes needed.

## Performance (Core Web Vitals)

- **Real-user metrics** (helm): `reportWebVitals()`
  (`apps/frontend/helm/src/lib/webVitals.ts`, called from `src/main.tsx`) measures
  LCP / INP / CLS / FCP / TTFB. Every page load reports them to telemetry, which
  the objectives below count; where the person agreed to tracking they also go
  through the tracking pipeline as
  the `perf.web_vitals` event (see [tracking-plan.md](tracking-plan.md)) — so
  field data lands in ClickHouse, not just lab Lighthouse runs.
- **Real-user metrics** (harbor): `features/telemetry/` sends LCP, INP and CLS and
  what broke, with the page and nothing about the visitor, so it needs no consent
  and stores nothing. It loads after the page and adds nothing visible to its
  weight (the vitals library is a chunk of its own).
- **Objectives** (helm and harbor, each its own): on 75 % of page loads LCP is
  under 2.5 s and INP under 200 ms; the browser's verdicts are counted by the collector and an alert
  follows ([runbooks.md](runbooks.md#service-levels)).
- **Bundle size** (helm): chunking is left to Vite/Rollup's defaults — a
  hand-rolled `manualChunks` that isolates React breaks React's load order at
  runtime. What a first visit downloads (the entry, its static imports and the
  stylesheet, gzipped) has a budget in `scripts/check-bundle-size.mjs`, and CI
  fails over it. The native plugins are loaded by the shells only
  (`lib/native.ts`).
- **Live updates** (helm): pushed events reach the screen in batches (250 ms),
  only the live feed renders them, and queries poll only while the event stream
  is closed.

## Supported browsers

Chrome and Edge 111, Firefox 128, Safari 16.4 (`build.target` in helm's
`vite.config.ts`): what Tailwind 4's CSS needs.

## Accessibility (a11y)

- Enforced in lint: `eslint-plugin-jsx-a11y` recommended rules are active in
  `apps/frontend/helm/eslint.config.js`.
- Checked in the browser: `e2e/tests/accessibility.spec.ts` runs axe on every
  page in both themes against WCAG 2.2 AA and allows no violation.
- The palette (`packages/design-tokens`) has its own test: every text token on
  every ground, in both themes. Chart colours are not text colours: beside a
  label they are a dot (`EventBadge`).
- `prefers-reduced-motion` turns animations and transitions off (`index.css`).
- The helm app shell (`src/app/Shell.tsx`) ships a skip-to-content link. The
  loading fallback (`PageFallback`) and toasts (`components/Toasts.tsx`) are
  announced with `role="status"`; form errors (`LoginForm`, `UserModal`) and
  error toasts with `role="alert"`. Keep new UI keyboard-navigable and labelled.

## Best Practices

- Security headers on helm's static server (`apps/frontend/helm/nginx.conf`):
  `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`,
  `Permissions-Policy` and a strict `Content-Security-Policy`: scripts only
  from the origin plus the theme bootstrap's `sha256-` hash, `connect-src`
  filled in from the environment's endpoints when the container starts
  ([deployment.md](deployment.md#frontends-endpoints-are-set-when-the-container-starts));
  `scripts/csp.mjs` fails the image build when the inline script's hash is stale.
- harbor's `next.config.mjs` sends the same headers plus
  `Strict-Transport-Security`. Its CSP (`lib/csp.mjs`) allows calls to the
  origin and the telemetry collector, and has no `'unsafe-inline'` for scripts: a kept page allows its own inline scripts by
  their hashes, worked out once when it is stored (`cache-handler.mjs`); a page
  made per visit carries a nonce (`middleware.ts`), which a kept page cannot,
  since everybody would get the same one. `pnpm check:served` checks both
  against the built server in CI, because they lean on how Next stores pages.
- No mixed content, HTTPS in production (cert-manager/ingress — see
  [deployment.md](deployment.md)).

## Lighthouse CI

The `ci-helm.yml` `lighthouse` job builds helm and runs `@lhci/cli` against the static
`dist/` using `apps/frontend/helm/.lighthouserc.json`. It asserts Performance
(≥ 0.8), Accessibility, Best Practices and SEO (≥ 0.9 each) at `warn` level, so
low scores show in the run but do not fail CI; switch an assertion to `error`
to enforce it. The SEO assertion cannot pass on helm: its `robots.txt` disallows
all crawling, which fails Lighthouse's crawlability audit, so switch the other
categories to `error`, not SEO. harbor is not audited by this job.

## PWA

helm is configured via `vite-plugin-pwa` in `vite.config.ts`: installable
manifest (`display: standalone`), auto-updating service worker, offline
app-shell precache, and a navigation fallback that never handles `/api/`. API
requests pass the service worker by: no API response is cached,
so a later user of the browser cannot read one back, and the runtime caches
older builds left are deleted on start-up and on logout (`src/lib/caches.ts`). Icons (`pwa-192x192.png`,
`pwa-512x512.png`, `apple-touch-icon.png`) live in `apps/frontend/helm/public/`.

## AEO / GEO (answer & generative engines)

`apps/frontend/helm/public/llms.txt` (the llmstxt.org
convention) describes the project for AI/answer engines. As deployed it is not
reachable by crawlers: helm serves it, helm's `robots.txt` disallows all
crawling, and its `/docs/*.md` links do not exist on that origin. To be
discoverable it must be served from harbor with links that resolve there.

## Adding a public page — checklist (harbor)

1. Create `apps/frontend/harbor/app/[locale]/<route>/page.tsx` (a React Server
   Component), with its texts in both files of `lib/messages/`.
2. Export `generateMetadata`, which calls `pageMetadata` (`lib/page.ts`).
3. Add it to `lib/pages.ts`: the sitemap lists it from there, and
   `middleware.ts` answers 404 to an address that is not in it.
4. `cached: true` there unless it must be rendered for each visit.

For an admin (helm) route instead: add the page under `apps/frontend/helm/src/pages/`,
register it in `src/app/routes.tsx` and `src/app/preload.ts`, mark it `<Seo … noindex />`, and keep it
out of any sitemap.
