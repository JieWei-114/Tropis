# Tracking plan (event-tracking dictionary & governance)

The contract for every user-behavior tracking event this system emits.
Code source of truth: `packages/shared/src/events/tracking-events.ts`
(`TRACKING_EVENTS`, exported from `@tropis/shared`). This doc is the
human-readable registry and the rules.

Pipeline recap (details in [tech-decisions.md → Tracking](tech-decisions.md#tracking-user-behavior-instrumentation)):
SDK tracker (`packages/sdk/src/tracking`) → `POST /api/v1/track` → event bus
topic `tracking-events` (messaging port) →
`features/tracking/processors/tracking.processor.ts` (worker role) →
ClickHouse `logs.user_behavior_v2` (schema: `apps/backend/src/features/tracking/migrations/clickhouse/0000-tracking-tables.sql`).
Where the lake runs, a Flink job reads the same topic into it ([tech-decisions.md](tech-decisions.md#data-platform-the-lake)).
Analysis: `infra/clickhouse/queries/` (see its `README.md`),
CH-UI (:8124) or Superset (:3200), both in the `tools` Docker Compose profile.

## THE RULE

> **New events must be added to `packages/shared/src/events/tracking-events.ts`
> AND to this doc BEFORE any code emits them.** Treat event names like API
> contracts: **add-only**. Never rename an event in place — deprecate the old
> entry (mark it here, keep the constant) and add a new one. Renames silently
> fork history in ClickHouse and break every saved query and dashboard.

Frontend code must import names from the dictionary
(`TRACKING_EVENTS.NAV_CLICK.name`) — **no string literals** at `track()` call
sites, because a typo in a literal creates a second event name and splits
that event's data across two names in ClickHouse. No lint rule enforces this;
it is checked in review. The only exceptions are inside the SDK itself (`page.view` in
`tracker.page()`, `experiment.exposed` in `tracker.exposeExperiment()`), which
has no dependency on `@tropis/shared`; those names are registered in the
dictionary and must be kept in sync.

## Naming convention

`<object>.<action>` — dot-separated, lowercase, `snake_case` within a segment.
Use `<area>.<object>.<action>` only when the object alone is ambiguous.

- Good: `page.view`, `nav.click`, `user.login`, `experiment.exposed`, `perf.web_vitals`
- Bad: `NavClick`, `clicked_nav`, `nav-click`, `login`

This is the **tracking** namespace only. The analytics pipeline's
`AnalyticsEventType` (`page_view`, `button_click`, `api_call`, `error`,
`purchase`; `ANALYTICS_EVENT_TYPES` in `packages/shared/src/events/event-types.ts`,
the one definition the backend and helm both import) is a
separate backend/ClickHouse contract and keeps its snake_case values — do not
"unify" it.

## Consent

Nothing is stored or sent before the person agrees. `createTracker` cannot be
made without a consent gate (`createTrackingConsent`,
`packages/sdk/src/tracking/consent.ts`), which answers in this order:

1. The browser refuses (Global Privacy Control, Do Not Track): no, and the
   question is not asked.
2. The person chose: their choice, kept in `localStorage` (`trk_consent`).
3. Neither: `untilChosen`, by default `'denied'` (opt-in: the EU, the UK and
   any region that is not known). helm uses the default.

Before consent an event is dropped, not kept for later, and no id exists.
Withdrawing drops unsent events and deletes `trk_anon_id` and `trk_session`.
helm asks with `<PrivacyChoices />` (`features/privacy/`), which stays reachable
at the foot of every page. This makes the numbers those of the people who
agreed, `perf.web_vitals` included. Errors, traces and what the
[service levels](runbooks.md#service-levels) count are telemetry
(`lib/telemetry.ts`; the public site's
`features/telemetry/`), carry no id of the person, and do not pass this gate.

A signed-in person's answer is kept in the audit trail
(`UserService.RecordTrackingConsent`; action `privacy.tracking_granted` or
`privacy.tracking_denied`, resource the version of the wording), because a
consent counts only when it can be shown. One given before signing in is
recorded at the sign-in (`lib/consentRecord.ts`); a visitor's is not, since
that would take an identity we do not have. Two open tabs may record the same
answer twice. Raise `NOTICE` there when the meaning of the wording changes.

## Base properties (auto-captured by the tracker)

Every event carries these — never duplicate them in `props`:

| Field                             | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `eventId`                         | UUID per event; the backend drops a repeated `eventId` (per tenant) for 24 h, so retries don't double-count                                                                                                                                                                                                                                                                                                                                                              |
| `eventName`                       | Registered name from this plan (max 128 chars)                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `anonymousId`                     | Device id, `localStorage` (`trk_anon_id`), made with the first event after consent, dropped on sign-out                                                                                                                                                                                                                                                                                                                                                                  |
| `userId`                          | The signed-in user's id (the token's `sub`), never an email: helm sets it on every sign-in, whatever the path (form, OAuth, a reload restoring the session), and clears it on sign-out, when the anonymous id is also dropped (`onSessionChange` in `state/zustand/authStore.ts`). Empty while signed out. Not proven on the public endpoint: `sendBeacon` cannot carry a token, so anyone can send any id. Use it to count, never to decide what somebody did or may do |
| `sessionId`                       | `sessionStorage` (`trk_session`), 30-min sliding window                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `page`                            | `location.pathname` at emit time                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `referrer`, `userAgent`, `screen` | Browser context (`screen` is `<width>x<height>`)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `timestamp`                       | Epoch ms, client clock; stored as sent, unless it is more than 24 h ahead of the server, which then uses the time it arrived                                                                                                                                                                                                                                                                                                                                             |

`tenant_id` is added server-side at ingest (`TrackingService.ingest`) from
the request's tenant: `X-Tenant-ID`, or `?tenant=` for `navigator.sendBeacon`
(the tracker's `tenantId` option; helm sets it from `VITE_TENANT_ID`). A batch
that names no tenant is rejected with `400 TENANT_REQUIRED` before anything is
published. Rules: [api-conventions.md](api-conventions.md#tenant).

`props` is a free-form JSON object per event (schemas below); stored as a JSON
string in ClickHouse — query with `JSONExtractString(props, 'key')`.

The tracker batches events (flush at 10 events, every 5 s, and on
`visibilitychange:hidden` / `pagehide` via `navigator.sendBeacon`); the ingest
endpoint accepts at most 100 events per batch and answers `202` once the batch
is published, `503` when it could not be (the batch can be retried: events are
deduplicated by `eventId`).

## Event registry

Call sites are in `apps/frontend/helm/src/` unless a row says otherwise.

| Name                 | When fired                                                                                                                                                                                                                        | Props                                                                                   | Owner    |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------- |
| `page.view`          | Auto on every SPA route change, and for the current page when consent is given (`<PageTracker />` in `app/PageTracker.tsx` → `tracker.page`)                                                                                      | `{ path: string }`                                                                      | frontend |
| `nav.click`          | Sidebar or mobile top-bar nav link clicked (`app/Shell.tsx`)                                                                                                                                                                      | `{ to: string; label: string }`                                                         | frontend |
| `user.login`         | Successful sign-in from the form, after the session has identified the user (`LoginForm`, both modes)                                                                                                                             | `{ mode: 'login' \| 'register' }`                                                       | frontend |
| `user.register`      | Account created via the register form, before auto-login (`LoginForm`)                                                                                                                                                            | none                                                                                    | frontend |
| `button.click`       | Generic UI button click (the `FireEventPanel` demo buttons)                                                                                                                                                                       | `{ label: string; eventType: string }`                                                  | frontend |
| `experiment.exposed` | User exposed to an experiment variant (`tracker.exposeExperiment`)                                                                                                                                                                | `{ experiment: string; variant: string }`                                               | shared   |
| `perf.web_vitals`    | A Core Web Vitals metric settled (`reportWebVitals` in `lib/webVitals.ts`)                                                                                                                                                        | `{ metric: string; value: number; rating: string; id: string; navigationType: string }` | frontend |
| `ui.error`           | An error boundary caught a render error (`reportUiError` in `lib/errorReporting.ts`); the message is not sent, it can hold user data                                                                                              | `{ boundary: string; route: string; errorName: string; chunkLoad: boolean }`            | frontend |
| `poll.answer`        | The question on the public site's `/changelog` answered (harbor's server, `features/poll/server/answer.ts`). Its ids are random for each answer, so it says nothing about who gave it, and it is left out of the visitors per day | `{ poll: string; choice: string }`                                                      | frontend |

`perf.web_vitals` sends `value` as `Math.round(metric.value)`
(`lib/webVitals.ts`), so CLS, a fraction below 1, always arrives as `0`; the
millisecond metrics are unaffected.

## Experiments (A/B tests)

The product decides _what a user sees_ (the backend's feature flags are
switches that turn a feature off, they do not split users); tracking measures _what happened_. Convention when an experiment
splits users:

1. **Emit an exposure event** the moment the user actually experiences the
   variant (not when the variant is chosen in the background):
   `tracker.exposeExperiment('new-onboarding', 'variant-b')` — this enqueues
   `experiment.exposed` with `{ experiment, variant }`. The event is
   registered in the shared dictionary as `TRACKING_EVENTS.EXPERIMENT_EXPOSED`.
2. **Experiment names** are kebab-case; **variants** are
   `control` / `variant-a` / `variant-b` (or descriptive kebab-case).
3. **One exposure per user per experiment** is what analysis assumes; the
   query dedupes with `min(timestamp)` per `anonymous_id`, so emitting on
   every render is tolerated but wasteful — prefer emitting once per session.
4. **Analysis** = ClickHouse join of exposures vs a conversion event, counting
   only conversions after first exposure:
   `infra/clickhouse/queries/experiment-results.sql`
   (conversion rate per variant). Only the tenant is a parameter
   (`SET param_tenant_id` at the top); the experiment name
   (`'new-onboarding'`) and the conversion event (`'user.login'`) are literals
   inside the `exposures` and `conversions` CTEs — edit them there.

## Adding a new event — checklist

1. Add the entry to `TRACKING_EVENTS` in
   `packages/shared/src/events/tracking-events.ts` (name, description, props
   schema in the doc comment).
2. Add a row to the registry table above (name / when fired / props / owner).
3. Only then emit it: `tracker.track(TRACKING_EVENTS.MY_EVENT.name, props)`.
4. No backend change needed — ingest is schema-agnostic (`event_name` is a
   `LowCardinality(String)` in `logs.user_behavior_v2`).
