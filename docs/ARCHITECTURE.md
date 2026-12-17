# starfield — architecture

The shape of the system and the reasoning behind each part. The options weighed and the costs
are in [DECISIONS.md](DECISIONS.md); the order it is built in is in [ROADMAP.md](../ROADMAP.md).
Guides for security, operations and releases are added to `docs/` with the milestones they
describe.

## 1. Principles

- One repo, one toolchain, one `pnpm` command to run everything locally.
- The browser never holds warehouse credentials or long-lived tokens. Sessions are httpOnly
  cookies issued by our API.
- Web and API share one origin in every environment (`/api/*` proxied), so there is no CORS, no
  token juggling, and Vite + React costs nothing extra.
- Contracts are zod schemas shared from `packages/contracts`, imported directly by both the API
  and the web app. Every route is registered as an OpenAPI route (`@hono/zod-openapi`,
  `createRoute` + `defineRoute` in `apps/api/src/lib/openapi.ts`), served merged at
  `GET /api/openapi.json`; the web still parses responses against the same zod schemas at
  runtime. No hand-written request types.
- Everything that runs dbt runs in a container we control (Fargate task), never inside the API
  process.

## 2. Repository layout (pnpm workspaces + Turborepo)

```
starfield/
  apps/
    web/            Vite + React SPA
    api/            Hono on Node 22 — HTTP API, auth callback, runner protocol, scheduler
    runner/         dbt runner image (Python + dbt-core adapters) launched per run
  packages/
    ui/             design system: tokens (CSS vars), primitives, icons, stories
    contracts/      zod schemas + OpenAPI + authorization matrix (`authz.ts`)
    db/             Drizzle schema, migrations, seed
    fixtures/       sample data shared by MSW and the seed
    config/         shared tsconfig, biome, vitest presets
  examples/
    acme-analytics-dbt/   the sample dbt project, baked into the runner image
  infra/
    cdk/            AWS CDK v2 (TypeScript) — all stages
  docs/
    README.md ARCHITECTURE.md OPERATIONS.md RELEASES.md SECURITY.md GITHUB-APP.md
    design/         review pillars, summary and the 21 per-screen reviews
  .github/workflows ci.yml (checks, images by digest)
```

Tooling

- **pnpm 10** workspaces, **Turborepo** for the task graph and caching
  (`turbo run lint typecheck test build`).
- **TypeScript 5.9**, strict, `moduleResolution: bundler`, project references per package.
- **Biome** for lint and format (one tool, no plugin sprawl).
- **Vitest** for unit and component tests; **MSW** for API mocking in tests and the
  fixture-only mode (`VITE_API_MOCK=true`).
- Node 22 LTS pinned via `.nvmrc` / `engines`; Corepack for pnpm.

## 3. Frontend — `apps/web`

| Concern | Choice | Why |
|---|---|---|
| Build | Vite 7 + React 19 + TS | Fast HMR, no framework layer to learn. |
| Routing | **TanStack Router** (file-based, typed search params) | Filters, sort, env scope, drawers and tabs all live in the URL; typed `search` params are exactly that. |
| Data | TanStack Query | Caching, polling of small status endpoints (`refetchInterval`), optimistic updates. |
| Forms | controlled components validated with zod schemas from `packages/contracts` | Same validation on both sides. |
| Styling | Tailwind v4 + CSS variable tokens in `packages/ui` | Tokens from the canvas: Instrument Sans / JetBrains Mono, cool neutrals, one accent, 32px controls, 6–8px radii, dark mode via `data-theme`. |
| Primitives | Radix UI (headless) wrapped in `packages/ui` (shadcn-style, code owned by us) | Dialog, Popover, Dropdown, Tabs, Switch, Tooltip, Checkbox, Toast (sonner). |
| Picker | our own Combobox on Radix Popover + cmdk list | The searchable picker from the canvas (type-ahead, groups, "8 of 42", footer action). |
| Tables | our own `Table` in `packages/ui`; paging and sorting in SQL, `LoadMore` on the client | Dense tables without a headless-table dependency; the design review moved the work to the database. |
| Command palette | cmdk | ⌘K as designed. |
| Charts | plain SVG (`Sparkline`, status strips, the 7-day runs chart) | Small charts; no charting library. |
| Lineage | own layered layout (`features/lineage/layout.ts`) rendered as SVG | DAG with focus/depth and colour overlays. |
| Log viewer | list with collapse/find/levels, incremental `GET …/logs?since=n` polling | The UI polls; SSE is designed, not built. |
| Icons | lucide-react | Stroke icons matching the canvas. |
| UI prefs | zustand (persisted) | Theme, palette, last project opened per workspace, snoozed attention items. Everything else: URL or server. |
| Stories | Storybook 9 for `packages/ui` | Design review of primitives against the canvas. |

Considered and not adopted (nothing depends on them): react-hook-form, TanStack
Table/Virtual, Recharts, @xyflow/react + elkjs, CodeMirror/Shiki, date-fns/cronstrue,
Playwright. Add one only when a screen needs it.

On server components: React Server Components need a framework/bundler that implements them
(Next.js, or Vite's experimental RSC plugin / Waku). A logged-in dashboard gains nothing from
them, so we skip RSC. If a public marketing/docs site is ever needed, it becomes its own Next.js
or Astro app in `apps/`, not a reason to move the dashboard. For users spread across regions the
SPA wins on the thing that matters for an app kept open all day: navigation renders locally and
only data crosses to the origin region; first paint on a cold load is the one place RSC wins,
and that is a marketing-site concern.

Where Next.js would have made life easier: file routing + middleware and same-app API. We get
the first from TanStack Router and the second from same-origin proxying (Vite dev proxy locally,
CloudFront behavior in AWS). Net: no burden lost by staying on Vite.

## 4. Backend — `apps/api`

| Concern | Choice | Why |
|---|---|---|
| Runtime | Node 22, TypeScript, one esbuild bundle in the container | Same language and tooling as web. |
| HTTP | **Hono** + `@hono/zod-openapi` | Small, typed routes, generates OpenAPI from zod for every route, merged at `GET /api/openapi.json`. |
| Contracts | zod schemas in `packages/contracts`, imported directly by both the API and web | Single source of truth; every route is OpenAPI-registered from these schemas, and the web also validates by importing the same zod schema on both sides. |
| Database | **Neon Postgres** for dev, staging and prod + **Drizzle ORM** + drizzle-kit migrations. RDS Postgres 16 only for the `dedicated` synth-only stage (`infra/cdk/lib/config.ts:91-101`) | SQL-first, typed, cheap migrations. Multi-tenancy: every tenant table carries `workspace_id`; Postgres RLS on the `starfield_app` role with `set_config('app.workspace_id', …)` per request (`docs/SECURITY.md`). |
| Auth | **WorkOS** AuthKit (SSO, password, "Continue with email"); API owns the OAuth callback and issues a signed httpOnly session cookie backed by the `sessions` table | Matches the Members & access design; Directory Sync/SCIM and audit-log export are WorkOS features we have not wired yet. |
| Authorization | route guards in `apps/api/src/lib/context.ts`: `requireUser` → `requireWorkspace` → `requireProject` → `requireProjectRole` (or `requireWorkspaceAdmin`), enforced per route in that order | `can(actor, action, projectId?)` in `packages/contracts/src/authz.ts` describes the same role matrix as data; the guards above are what enforce it. |
| Secrets | AWS Secrets Manager + KMS; connections stored as secret ARNs, never plaintext in Postgres (`lib/secrets.ts`) | Credentials go from the form to the secret store and reach a runner only in its run spec. |
| Jobs & runs | The API launches one **ECS Fargate** task per queued run directly (`lib/launcher.ts`, `RUNNER_LAUNCH=ecs`, capped by `RUNNER_MAX_CONCURRENT`); the task claims a run, streams log batches and results to the API, and exits | Isolation per run, no long-running work in the API, no queue service in between. |
| Scheduling | one tick (`apps/api/src/scheduler/`, croner, advisory lock): enqueues due cron jobs, sweeps lost runs, relaunches for runs still queued. On AWS, EventBridge Scheduler invokes a small Lambda once a minute that calls `/api/internal/scheduler/tick`; locally the API ticks in process every 30 s (`SCHEDULER_IN_PROCESS`) | One lock means any number of API tasks never double-fire a job, and the clock lives outside the API so a deploy cannot pause it. |
| Artifacts & logs | S3 (manifest.json, semantic_manifest.json, run_results.json, sources.json, catalog.json, logs.txt) with lifecycle rules; `manifest.json` is ingested into `models` for Lineage and Model detail | Cheap, durable; tenant-checked download route. |
| Realtime | designed as SSE, not built; the UI polls small status endpoints (`/runs/active`, `/runs/:id/status`, `/logs?since=n`) | Polling of < 500 B payloads was cheaper than a streaming path at the run volumes starfield targets; SSE is planned (ROADMAP.md). |
| Structured log events | dbt JSON logs parsed into `run_logs`; `run_results.json` into `run_results`; issues upserted by signature (`test:<name>`, `source:<name>`, `run:<job>`) | Avoids a search cluster. |
| Notifications | Slack incoming webhooks, PagerDuty Events v2, generic webhooks (Bearer token, not HMAC-signed), email via SES, from `apps/api/src/alerts` (rules per project, channels per workspace); every attempt is an `alert_deliveries` row, plus an in-app `notifications` row for each resolved recipient (none written when a rule has no recipients) | No retry queue; a failed delivery is recorded and visible. |
| Audit log | append-only `audit_events` table (`packages/db/src/schema.ts:411`) | Immutable, exportable; SIEM streaming is a later feature. |
| Observability | CloudWatch logs, ALB/ECS alarms, and the API's own Embedded Metric Format metrics that gate deployments (`lib/metrics.ts`) | Enough to run production; OpenTelemetry and Sentry were proposed and not adopted. |

## 5. Runner — `apps/runner`

- Docker image: Python 3.12 with one virtualenv per supported dbt line under `/opt/dbt/<line>`
  (`packages/contracts/dbt-versions.json`: 1.9, 1.10, 1.11, 1.12; each with the snowflake,
  bigquery, databricks, redshift, postgres and duckdb adapters), entrypoint
  `python -m starfield_runner --once`. The run spec names the line; the executor runs that `dbt`.
- The package receives a run spec at claim (repo ref, commands, env, the resolved warehouse
  profile, the per-run token), checks out the repository (a local path map in dev; otherwise the
  GitHub App installation token built into the spec wins, with `GITHUB_TOKEN` only as a fallback
  for private clones — see `docs/GITHUB-APP.md`), writes `profiles.yml` from the spec, executes
  commands step by step,
  posts JSON log batches, per-node results and artifacts to `/api/runner/*`, heartbeats, and
  finishes. It never touches Postgres, S3 or Secrets Manager: its task role has no AWS
  permissions (`infra/cdk/lib/runner-stack.ts`).
- The sample project (`examples/acme-analytics-dbt`) is baked into the image; a sample run
  (`RunSpec.sample`, protocol 3) copies it into the workdir and builds against a DuckDB file
  created there and deleted with the workdir.
- Command overrides and per-environment connections are plain inputs to the spec, which is how
  "Run with overrides" stays cheap.

## 6. Infrastructure and CI

Stages `dev`, `staging`, `prod` (and the synth-only `dedicated`) share one CDK app; the stacks,
what each holds and how to operate them are tabulated in `docs/OPERATIONS.md`. Dev and
staging can share an AWS account; production should have its own. Dev runs NAT-less in public subnets
behind security groups; staging and prod are prod-shaped (private subnets, NAT, interface
endpoints). Everything is deployed by image digest built once in CI; the release model and what
of it is built are in `docs/RELEASES.md`. Stacks are deployed by name with
`--exclusively`, by the release workflow or by hand.

## 7. Decisions

The reasoning behind the main choices (where dbt runs, how workspaces are kept apart, runner
authentication, the metadata database, scheduling, dbt upgrades, rendering) is in
`docs/DECISIONS.md`, with the options that were weighed and what each costs. Tooling choices:

- Lint and format: **Biome**, one tool.
- API framework: **Hono**. Fastify remains the fallback if its plugin ecosystem is ever needed.
- Server components: **not used**; a static SPA on a CDN and an API in a VPC.
- Identity: WorkOS, kept behind the auth seam so another identity provider can replace it.
- Metadata database: Postgres. Neon in the reference deployment; the CDK app also carries an RDS
  path (`database: "rds"`) for a company that wants everything inside its own AWS account.
- dbt versions: a project pins one of the lines the runner image ships; a platform upgrade never
  moves a project to a new dbt version on its own.
