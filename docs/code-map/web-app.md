# Web app: routes, data and the UI kit

How the console SPA is put together: `apps/web` (routes, feature screens, data hooks, mocks) and `packages/ui` (tokens, theme, components), and how the zod schemas in `packages/contracts` validate every response in the browser. Read this before adding a screen, a query, a kit component or a web test.

## At a glance

```mermaid
flowchart LR
  URL[Browser URL] --> RF[Route file in src/routes]
  RF -->|validateSearch| SP[Typed search params]
  RF -->|loader ensureQueryData| QO[queryOptions in queries.ts]
  RF -->|props and onX callbacks| FP[Feature page in src/features]
  FP -->|useSuspenseQuery or useQuery| QO
  QO --> CL[api in client.ts]
  CL -->|Vite proxy in dev| API[Hono API]
  CL -.->|VITE_API_MOCK| MSW[MSW handlers and fixtures]
  API --> ZOD[Contract zod parse]
  MSW --> ZOD
  ZOD --> QC[TanStack Query cache]
  QC --> FP
  ST[zustand ui store] --> FP
  FP --> KIT[UI kit components and tokens]
```

## Layout

| Folder | What lives there |
|---|---|
| [`apps/web/src/routes`](../../apps/web/src/routes) | One file per URL. Params, search schema, loader, and a thin component that hands URL state to a feature page. |
| [`apps/web/src/features`](../../apps/web/src/features) | Screens grouped by area (`runs`, `jobs`, `workspace`, …), plus `shell` (sidebars, top bar, palettes, nav lists) and `shared` (pickers, avatar, filter menu). |
| [`apps/web/src/lib/api`](../../apps/web/src/lib/api) | `client.ts` (fetch + parse + 401 handling) and `queries.ts` (every query key, query and mutation hook). |
| [`apps/web/src/lib`](../../apps/web/src/lib) | `search.ts` (env scope), `stores/ui.ts` (persisted prefs), `status.ts` (status → tone/label maps), `role.ts` (the caller's project role), `dbt.ts`, `github.ts`. |
| [`apps/web/src/mocks`](../../apps/web/src/mocks) | MSW handlers, the browser worker (mock mode) and the Node server (tests). |
| [`packages/ui/src`](../../packages/ui/src) | `tokens.css`, `theme.css`, components and their stories and tests; public surface is `index.ts`. |
| [`packages/contracts/src`](../../packages/contracts/src) | zod read models and action/input schemas shared by API, web and mocks. |
| [`packages/fixtures/src`](../../packages/fixtures/src) | Sample data typed by the contracts; used by MSW, the DB seed and a few API routes. |

## Routing

TanStack Router with file routes. The Vite plugin ([`tanstackRouter`](../../apps/web/vite.config.ts#L8)) regenerates `src/routeTree.gen.ts` while `vite` runs; the [`build`](../../apps/web/package.json#L8) and [`typecheck`](../../apps/web/package.json#L10) scripts run `tsr generate` first. The file is gitignored, so a fresh checkout has no route tree until one of those runs. [`routeFileIgnorePrefix`](../../apps/web/tsr.config.json#L4) makes the generator skip files in `routes/` prefixed with `-`.

[`main.tsx`](../../apps/web/src/main.tsx#L23) builds the router with `context: { queryClient }`, `defaultPreload: "intent"` (hover preloads the chunk and loader) and `PagePending` as the default pending component. It also reloads once on `vite:preloadError`, so a tab opened before a deploy survives missing chunks.

Route tree, by file name:

- [`__root.tsx`](../../apps/web/src/routes/__root.tsx#L62) — `RootLayout` applies theme and palette, mounts `TooltipProvider` and `Toaster`. Its [`ErrorPage`](../../apps/web/src/routes/__root.tsx#L49) is the only error component for most routes (full screen, "Not found" on a 404 `ApiError`).
- [`index.tsx`](../../apps/web/src/routes/index.tsx#L9) and [`w.$workspace.index.tsx`](../../apps/web/src/routes/w.$workspace.index.tsx#L10) are redirect-only: first workspace, then the remembered project (`lastProject` in the UI store) or Get started.
- [`w.$workspace.tsx`](../../apps/web/src/routes/w.$workspace.tsx#L4) loads `meQuery` and `workspaceQuery` for everything below it.
- [`w.$workspace._ws.tsx`](../../apps/web/src/routes/w.$workspace._ws.tsx#L7) is a pathless layout (`_ws`) that wraps workspace-level screens in `WorkspaceShell`. Under it, [`w.$workspace._ws.$section.tsx`](../../apps/web/src/routes/w.$workspace._ws.$section.tsx#L25) is a catch-all: `beforeLoad` 404s any section not in [`workspaceNav`](../../apps/web/src/features/shell/workspaceNav.ts#L22) (plus `profile`), and a `switch` picks the page. One merged [`search`](../../apps/web/src/routes/w.$workspace._ws.$section.tsx#L14) schema serves all sections. `projects/new` is its own static route and wins over `$section`.
- [`w.$workspace.p.$project.tsx`](../../apps/web/src/routes/w.$workspace.p.$project.tsx#L11) is the project layout: `ProjectShell`, `projectQuery` loader (404 → `notFound()`), and `validateSearch: projectSearch`. It is not under `_ws`.
- `w.$workspace.p.$project.<screen>.tsx` — one per project screen; `runs.$runId`, `jobs.$jobId` and `models.$model` are detail routes. [`w.$workspace.p.$project.$.tsx`](../../apps/web/src/routes/w.$workspace.p.$project.$.tsx#L6) is a splat placeholder for unknown sections.
- Signed-out: `sign-in.tsx`, `invite.$token.tsx`, `workspaces.new.tsx`.

**URL owns screen state.** Filters, tabs, drawers and the env scope are search params, validated with zod in the route file. The route passes values and `onX` callbacks to the page; callbacks call `navigate({ search, replace: true })` and drop values equal to the default so URLs stay short (see [`RunsRoute`](../../apps/web/src/routes/w.$workspace.p.$project.runs.index.tsx#L39)). Every project screen extends [`projectSearch`](../../apps/web/src/lib/search.ts#L4) (`env`, default [`DEFAULT_ENV`](../../apps/web/src/lib/search.ts#L7) `"prod"`); cross-screen links go through [`useProjectNav`](../../apps/web/src/features/shell/useProjectNav.ts#L20), which uses [`keepEnv`](../../apps/web/src/lib/search.ts#L10) to carry the scope. Environment-bound loaders put `env` in `loaderDeps` so the query key changes with it.

**Feature folders.** One folder per sidebar area; the entry is `<Area>Page.tsx` taking `workspace`, `project`, URL values and callbacks as props. Pages never parse the URL themselves. Pure logic sits next to the page with unit tests (`jobs/commandLint.ts`, `lineage/layout.ts`).

| Route files | Feature folder |
|---|---|
| `p.$project.index` (Home) | `features/home` |
| `p.$project.runs.*`, `jobs.*`, `models.*`, `metrics`, `agents`, `tests`, `sources`, `issues`, `lineage`, `alerts`, `environments`, `repository`, `settings`, `upgrade` | the folder of the same name (`settings` → `features/settings`) |
| `_ws.$section` | `features/workspace` (one page per section), `features/profile` for `profile` |
| `_ws.projects.new` | `features/workspace/NewProjectWizard.tsx` |
| `sign-in`, `invite.$token`, `workspaces.new` | `features/onboarding` |
| layouts `w.$workspace._ws`, `w.$workspace.p.$project` | `features/shell` |

Sidebars and top bars are [`ProjectShell`](../../apps/web/src/features/shell/ProjectShell.tsx#L44) and [`WorkspaceShell`](../../apps/web/src/features/shell/WorkspaceShell.tsx#L36); project nav is [`projectNav`](../../apps/web/src/features/shell/nav.ts#L29). For the run screens see [runs.md](runs.md); Metrics reads the health that [runs.md](runs.md) step 11 works out, and its panel is a drawer that loads `metricDetailQuery` behind `enabled` and keeps the open metric in `?metric=`; the panel's SQL section ([`MetricSqlSection`](../../apps/web/src/features/metrics/MetricSqlSection.tsx)) loads `metricSqlQuery` on its own, for the period and split in `?grain=` and `?split=`, so a compiler that is down leaves the rest of the panel working; for jobs and alerts see [jobs-scheduling-alerts.md](jobs-scheduling-alerts.md); for sign-in and invitations see [auth-and-tenancy.md](auth-and-tenancy.md); for the GitHub steps of the wizard see [github.md](github.md).

## Data fetching and the contract boundary

All HTTP goes through [`api(path, schema, init)`](../../apps/web/src/lib/api/client.ts#L19). It fetches same-origin with cookies, and then:

- On 401 (outside `/sign-in`) it calls `location.assign("/sign-in?…next=…")`, keeping an invite token and adding `reason=expired` if `/api/me` had succeeded earlier in this tab ([`hadSession`](../../apps/web/src/lib/api/client.ts#L16)). It still throws afterwards.
- On any other non-2xx it throws [`ApiError`](../../apps/web/src/lib/api/client.ts#L3) with `status` and the body's `message`.
- On success it returns `schema.parse(json)`. **This parse is the contract boundary**: the schema is the same zod object the API uses, imported from `@starfield/contracts` (the package exports TypeScript source, and Vite bundles zod into the app). There is no generated client. A response that drifts from the contract throws a `ZodError` inside the query, not a type error at build time.

[`queries.ts`](../../apps/web/src/lib/api/queries.ts) is the only place that knows URLs. Conventions:

- **Reads are `queryOptions` factories** (`xQuery(workspace, project, …)`). Loaders call `context.queryClient.ensureQueryData(xQuery(...))` and pages call `useSuspenseQuery(xQuery(...))` with the same arguments, so navigation fetches once and the page renders from cache. Secondary data (tabs, drawers, expanded rows, pickers) uses `useQuery` with `enabled`.
- **Query keys** are `[resource, workspace, project?, …specifics]`, e.g. `["runs", ws, project, filters]`. Mutations invalidate by prefix (`["runs", ws, project]`), so put env, filters and ids after the scope. [`useProjectSettingsAction`](../../apps/web/src/lib/api/queries.ts#L1013) shows the narrow form: invalidate only the tab the action touched.
- **Writes are `useXAction` / `useSaveX` hooks** wrapping `useMutation`, posting a contract input (`JobInput`, `TestsAction`, …) and invalidating the affected keys in `onSuccess`.
- **Polling targets small endpoints.** [`activeRunsQuery`](../../apps/web/src/lib/api/queries.ts#L427) polls every 2 s only while something runs; [`useActiveRuns`](../../apps/web/src/lib/api/queries.ts#L438) invalidates `runs`, `home` and `jobs` once when the count drops to zero. [`runStatusQuery`](../../apps/web/src/lib/api/queries.ts#L306) / [`useRunStatus`](../../apps/web/src/lib/api/queries.ts#L317) do the same for one run, and [`stepLogsQuery`](../../apps/web/src/lib/api/queries.ts#L346) pages logs with `since`. Finished-run tabs use `staleTime: Infinity` ([`runTab`](../../apps/web/src/lib/api/queries.ts#L377)). Other intervals: `planQuery` 60 s, `getStartedQuery` 3 s while the sample run moves, `connectionsQuery` 2 s and `environmentsQuery` 600 ms while a connection test runs.
- Defaults are set once in [`main.tsx`](../../apps/web/src/main.tsx#L19): `staleTime: 10_000`, `retry: 1`.

**Errors.** Loader failures reach the root `ErrorPage`; detail loaders turn a 404 `ApiError` into `notFound()` (e.g. [`models.$model`](../../apps/web/src/routes/w.$workspace.p.$project.models.$model.tsx#L10)). There is no global mutation error handler: each call site passes `onSuccess`/`onError` and shows `toast.success`/`toast.error` from the kit, or an inline [`Alert`](../../packages/ui/src/components/composites.tsx#L194) via [`useAlert`](../../packages/ui/src/components/composites.tsx#L247) when the message needs reading.

### What a project viewer sees

The console hides the controls it knows the API will refuse, in one place. The workspace role cannot answer this: a project viewer and a project developer are both workspace `member`, so the only thing that tells them apart is the project grant.

- [`ProjectDetail.role`](../../packages/contracts/src/index.ts#L371) carries the caller's **effective** project role, resolved once by [`requireProject`](../../apps/api/src/lib/context.ts#L74) and returned by [`GET .../projects/:project`](../../apps/api/src/routes/projects.ts#L42) — workspace owner/admin/service is `admin`, anyone else gets their highest grant.
- [`useProjectRole` / `useCanEdit` / `useCanAdmin`](../../apps/web/src/lib/role.ts#L14) read it off the cached project query. `useCanEdit` is false only for `viewer` and mirrors every route guarded `requireProjectRole("developer")`. `useCanAdmin` is true only for `admin` and mirrors every route guarded `requireProjectRole("admin")` — including the `adminOnly` action list inside `projectSettings.ts`'s single `/settings/actions` handler (`save_general`, `add_member`, `set_role`, `remove_member`, `revoke_invite`, `create_token`, `revoke_token`, `pause`, `resume`, `delete`); `set_notification` is on neither list, so Settings → Notifications stays open to every project member.
- With `useCanEdit` false, these do not render at all (hidden, not disabled): New job, the row pause/resume switch, Run now and Edit on [`JobsPage`](../../apps/web/src/features/jobs/JobsPage.tsx#L45); the whole action toolbar of [`JobDetailDrawer`](../../apps/web/src/features/jobs/JobDetailDrawer.tsx#L20), which also means a hand-typed `?mode=edit` falls back to the read-only drawer; Run now on [`HomePage`](../../apps/web/src/features/home/HomePage.tsx#L20) and on [`RunsPage`](../../apps/web/src/features/runs/RunsPage.tsx#L38) plus its per-row Cancel; cancel, re-run and "run failed tests" on [`RunDetailPage`](../../apps/web/src/features/runs/RunDetailPage.tsx#L64); Mute/Resolve/Reopen and "Create alert rule" on [`IssuesPage`](../../apps/web/src/features/issues/IssuesPage.tsx); Mute/Unmute, "Run all tests" and "Re-run this test" on [`TestsPage`](../../apps/web/src/features/tests/TestsPage.tsx); "Check freshness now", per-row Check/Snooze and "Edit thresholds" on [`SourcesPage`](../../apps/web/src/features/sources/SourcesPage.tsx); the model build (Run) button on [`ModelDetailPage`](../../apps/web/src/features/models/ModelDetailPage.tsx) and the selection panel's build button on [`LineagePage`](../../apps/web/src/features/lineage/LineagePage.tsx); New rule, the enable switch, Delete, channel Test and the rule drawer's Save/"Send test alert" on [`AlertsPage`](../../apps/web/src/features/alerts/AlertsPage.tsx) — a hand-typed `?rule=new` or `?rule=<id>` falls back to no drawer, the same way `?mode=edit` does on Jobs.
- With `useCanAdmin` false, these do not render: "Test connections", "+ Add environment", the row Edit toggle (so its Save/"Set as production"/Delete never mount) and the connection-card Test button on [`EnvironmentsPage`](../../apps/web/src/features/environments/EnvironmentsPage.tsx); the branch/subdirectory inputs and Save row on [`RepositoryPage`](../../apps/web/src/features/repository/RepositoryPage.tsx) fall back to plain text; and on [`SettingsPage`](../../apps/web/src/features/settings/SettingsPage.tsx) the General, Members, API tokens and Danger zone tabs are not in the tab list at all — a hand-typed `?tab=general` (or `members`, `tokens`, `danger`) falls back to Notifications, the one tab every project member keeps.
- **Reads are never gated**, and nothing keys off the workspace role. This is a display hint only: [`requireProjectRole`](../../apps/api/src/lib/context.ts#L137) is the enforcement ([auth-and-tenancy.md](auth-and-tenancy.md)), so a new mutation control needs the guard on its route *and* a `canEdit`/`canAdmin` check here.
- [`projectRole.test.tsx`](../../apps/web/src/features/shared/projectRole.test.tsx) is the one place all of this is asserted, screen by screen, at `viewer`, `developer` and `admin`.

## State, mocks and fixtures

**Client state** is minimal. [`useUiStore`](../../apps/web/src/lib/stores/ui.ts#L22) (zustand, persisted to localStorage key `starfield.ui`) holds `theme`, `palette`, `lastProject` per workspace, and `snoozed` attention items. Everything else is URL or server state. Non-React code reads it with `useUiStore.getState()` (the workspace index redirect does).

**MSW.** [`handlers`](../../apps/web/src/mocks/handlers.ts#L61) implement the API surface from `@starfield/fixtures` and parse request bodies with the contract input schemas. They are active in two cases only:

- **Tests, always**: [`test-setup.ts`](../../apps/web/src/test-setup.ts#L6) starts the Node [`server`](../../apps/web/src/mocks/server.ts#L5) with `onUnhandledRequest: "error"` and resets overrides after each test.
- **Mock mode in the browser**: [`enableMocks`](../../apps/web/src/main.tsx#L53) starts the worker only when `VITE_API_MOCK=true` (the `web-mock` launch config). Otherwise, including production, the worker is never imported.

MSW takes the first matching handler, so static paths must come before `:param` paths (see the [`slug-available`](../../apps/web/src/mocks/handlers.ts#L69) handler). `public/mockServiceWorker.js` is gitignored; [`msw:init`](../../apps/web/package.json#L12) (`pnpm --filter @starfield/web msw:init`) writes it.

**Fixtures** ([`packages/fixtures/src/index.ts`](../../packages/fixtures/src/index.ts#L5), re-exporting one module per area) are typed by the contracts and hold in-memory state that mock mutations update. The same package feeds the DB seed ([`seed.ts`](../../packages/db/src/seed.ts#L4) imports it as `fx`) and a few API routes, so a fixture edit can change seeded data and API output, not only mocks.

## The UI kit and theming

`@starfield/ui` exports source, not a build: [`index.ts`](../../packages/ui/src/index.ts), plus `./tokens.css` and `./theme.css`. The web app's [`styles.css`](../../apps/web/src/styles.css#L2) imports `theme.css` and adds `@source "../../../packages/ui/src"` so Tailwind generates classes used only inside the kit.

- [`tokens.css`](../../packages/ui/src/tokens.css#L4) is the only place raw colours, type sizes, radii and shadows live. Components use tokens, never hex values.
- [`theme.css`](../../packages/ui/src/theme.css#L9) maps tokens into Tailwind v4 via `@theme inline` (`bg-surface`, `text-fg-muted`, `border-border`, `bg-console`, `text-chart-1`, …), defines the `dark` variant as [`[data-theme="dark"]`](../../packages/ui/src/theme.css#L7), loads Instrument Sans and JetBrains Mono, and sets base styles (pointer cursor on enabled buttons, focus ring).
- **Primitives** wrap Radix (dialog, drawer, dropdown, popover/tooltip, tabs, switch, checkbox), sonner ([`Toaster`](../../packages/ui/src/components/toast.tsx#L4)) and cmdk (`CommandPalette`, [`Picker`](../../packages/ui/src/components/picker.tsx#L72)).
- **Composites** encode board patterns; reuse them instead of hand-rolling: [`StatTile`](../../packages/ui/src/components/misc.tsx#L61), [`Card`](../../packages/ui/src/components/misc.tsx#L177), [`EmptyState`](../../packages/ui/src/components/misc.tsx#L162), [`BarStrip`](../../packages/ui/src/components/composites.tsx#L33) (one cell per run), [`History`](../../packages/ui/src/components/composites.tsx#L81) (a `"ggwf.."` run-history string as a `BarStrip`; used by Jobs, Tests, Sources), [`TableFooter`](../../packages/ui/src/components/composites.tsx#L156) ("Showing n of m" plus pager), [`FactsGrid`](../../packages/ui/src/components/composites.tsx#L307), [`SplitButton`](../../packages/ui/src/components/composites.tsx#L103), [`CodeBlock`](../../packages/ui/src/components/composites.tsx#L252), [`LoadMore`](../../packages/ui/src/components/list.tsx#L6), status marks (`StatusBadge`, `StatusDot`, `RunButton`) and the shell parts (`AppShell`, `PageHeader`, `Sidebar*`, `TopBar*`).
- **`CommandPalette`** (`⌘K`, [`command-palette.tsx`](../../packages/ui/src/components/command-palette.tsx#L40)) is the presentational ⌘K dialog and already lives in the kit. Each shell wraps it with its own data hook — [`Palette`](../../apps/web/src/features/shell/Palette.tsx#L9) (project scope: screens, environments, projects, and the search index) and [`WorkspacePalette`](../../apps/web/src/features/shell/WorkspacePalette.tsx#L7) (workspace scope: nav and projects only) — because the two scopes query different data; there is nothing presentational left in either wrapper to promote.
- **Storybook 9** ([`.storybook/preview.ts`](../../packages/ui/.storybook/preview.ts#L4)) loads `theme.css`, has a light/dark toolbar, and runs the a11y addon with `test: "error"`. `pnpm --filter @starfield/ui storybook` serves it on 6006; the package's [`build`](../../packages/ui/package.json#L15) script is `storybook build`, so `turbo run build` builds Storybook.

**Theming has two independent axes**, both attributes on `<html>`:

- Theme `light | dark | system`: [`applyTheme`](../../apps/web/src/lib/stores/ui.ts#L52) always writes a resolved `data-theme="light|dark"`, and [`watchSystemTheme`](../../apps/web/src/lib/stores/ui.ts#L59) follows OS changes while on System. Tokens switch at [`[data-theme="dark"]`](../../packages/ui/src/tokens.css#L127).
- Palette `warm | platform`: [`applyPalette`](../../apps/web/src/lib/stores/ui.ts#L67) sets `data-palette="warm"` (the default) or removes the attribute for Platform. Warm overrides start at [`[data-palette="warm"]`](../../packages/ui/src/tokens.css#L165) with the warm dark block at [`[data-palette="warm"][data-theme="dark"]`](../../packages/ui/src/tokens.css#L229); `--console-*` tokens are never overridden. Users switch theme in [`ThemeToggle`](../../apps/web/src/features/shell/ThemeToggle.tsx#L20) (sidebar footer) and palette in [`ProfilePage`](../../apps/web/src/features/profile/ProfilePage.tsx#L15).

**Dev proxy.** [`vite.config.ts`](../../apps/web/vite.config.ts#L12) serves on 5173 and proxies `/api` to `API_ORIGIN` or `http://localhost:8787`. If the API is down, the proxy answers 503 with a JSON `message` telling you to start it, and `api()` surfaces that message. In deployed stages CloudFront routes `/api/*` to the API (see [infra-and-deploy.md](infra-and-deploy.md)). The production build folds sub-20 KB chunks into their importers and puts `lucide-react` in a shared `icons` chunk.

## Design rules that constrain code

The console follows a few standing rules. What they mean for code:

- **Fetch what is on screen.** List payloads carry ids and counts. Tabs, drawers, expanded rows and pickers own their query behind `enabled` (`runTab`, `testDetailQuery`, [`connectionPicksQuery`](../../apps/web/src/lib/api/queries.ts#L904), the command palette's `enabled: open`). Lists page on the server: besides Runs, the workspace Connections and Audit tables page and filter server-side too ([`connectionsPageQuery`](../../apps/web/src/lib/api/queries.ts#L889), [`auditQuery`](../../apps/web/src/lib/api/queries.ts#L1422)) — `ConnectionsPage`/`AuditPage` carry the page plus `total`, and `ConnectionsPage` also carries `types`/`ownerTeams`/`expiringCount` as facets over the whole workspace so the filter chips and owner picker don't collapse as the table narrows. `connectionsQuery` (the older, unpaged `GET .../connections`) still backs the connection pickers, which load the full list for a searchable dropdown.
- **Poll a small status endpoint, never the page.** Poll only while something moves, stop on a terminal state, and refetch the full read model once on the transition (`useActiveRuns`, `useRunStatus`). Status endpoints are budgeted under 500 B.
- **Shared vocabulary.** Statuses, actions and summaries come from `@starfield/ui` with fixed wording and the maps in [`lib/status.ts`](../../apps/web/src/lib/status.ts); screens do not invent labels or restyle primitives.
- **Real by default.** No control whose only effect is a toast, no `setTimeout` spinners. A wait shows `isPending` or polled state. Toasts confirm; failures that need reading go in an inline `Alert`.

## Invariants and gotchas

- `routeTree.gen.ts` is generated and gitignored. Plain `tsc` on a fresh checkout fails; use `pnpm --filter @starfield/web typecheck`, which runs `tsr generate`.
- Loader and page must call the **same** query factory with the **same** arguments, or the page fetches a second time and suspends.
- Adding a workspace section needs both a [`workspaceNav`](../../apps/web/src/features/shell/workspaceNav.ts#L22) entry (or `beforeLoad` 404s) and a `case` in the `$section` switch. A whitelisted id with no case silently renders `WorkspaceSettingsPage` (the `default`).
- A new search param must be added to that route's zod schema; `validateSearch` returns only what the schema declares, so an undeclared param never reaches the page.
- `WorkspaceOverview` is defined in `queries.ts` ([L107](../../apps/web/src/lib/api/queries.ts#L107)), not in contracts: the one read model outside the boundary.
- In tests every endpoint a component touches needs an MSW handler, even if the real API already serves it, because unhandled requests fail the test.
- There is no pre-paint theme script in `index.html`; `data-theme` is applied in `RootLayout`'s effect, so first paint uses the light `:root` tokens. The `dark:` variant keys off the attribute, not `prefers-color-scheme`.
- The kit is consumed as source. Tailwind only sees kit classes through the `@source` line in `styles.css`; moving the package breaks styling without a build error.
- `api()` performs a full-page redirect on 401. Do not catch 401 to show UI; the sign-in screen owns that state through its `reason` param.
- Hiding a control is `ProjectDetail.role`'s job, never `can()` from contracts and never the workspace role from `/api/me`. `can()` is documentation and is not called at runtime.

## Where to change things

- **Add a new project page**: agree the design first (a sketch in the pull request is enough); add the read model to `packages/contracts/src/index.ts` (like [`UpgradeReport`](../../packages/contracts/src/index.ts#L2941)); add the API route in [`apps/api/src/routes`](../../apps/api/src/routes) and mount it with `app.route` in [`app.ts`](../../apps/api/src/app.ts#L78) (the upgrade report, [`upgradeReportRoutes`](../../apps/api/src/routes/upgradeReport.ts#L154), is a small end-to-end example); add a fixture and handler in `packages/fixtures` and `mocks/handlers.ts`; add `xQuery` to `queries.ts`; create `routes/w.$workspace.p.$project.<name>.tsx` extending `projectSearch` with a loader; create `features/<name>/<Name>Page.tsx` using `useSuspenseQuery`; add a `projectNav` entry if it belongs in the sidebar; write `<Name>Page.test.tsx`.
- **Add a workspace-level section**: contract + API as above; `workspaceNav` entry; a `case` and any search params in `w.$workspace._ws.$section.tsx`; page in `features/workspace`.
- **Add a filter or tab to an existing screen**: extend the route's search schema, pass value and callback to the page, drop the default from the URL in the callback. If the tab has its own data, add an `enabled` query and endpoint rather than widening the list payload.
- **Show live progress for something new**: add a small status schema to contracts and a status endpoint to the API; add a polling query with a conditional `refetchInterval` and a hook that invalidates the full read model on the terminal transition, modelled on `useActiveRuns`.
- **Add or change a kit component**: component in `packages/ui/src/components`, export from `index.ts`, story next to it (a11y must pass), test if it has behaviour; new colours go in `tokens.css` for light, dark and warm, then map them in `theme.css`.
- **Change a colour or type token**: `tokens.css` only (all four blocks where relevant); check contrast in Storybook's dark toolbar and in the app with both palettes.
- **Add a mutation**: contract input schema, API handler with its `requireProjectRole` guard, `useXAction` in `queries.ts` with prefix invalidation, MSW handler that parses the same input, a toast or inline `Alert` at the call site, and — if it is a project mutation — a `useCanEdit` check so a viewer never sees the control.
- **Add a product analytics event**: one `track("event_name", { workspace, project, ... })` call from [`src/lib/analytics.ts`](../../apps/web/src/lib/analytics.ts) at the mutation's `onSuccess` (or the relevant click handler) — never secrets, connection details or a third party's email. `analytics.ts` is a no-op with no `VITE_POSTHOG_KEY`, in tests (`MODE === "test"`), and with Do Not Track on, so no import elsewhere needs its own guard. Page views are tracked once, from the `router.subscribe("onResolved", …)` in `main.tsx`; `identify`/`group` run in `WorkspaceShell`, `reset` in `useLogout`.

## Tests

- Run `pnpm --filter @starfield/web test` and `pnpm --filter @starfield/ui test` (vitest, jsdom). Web picks up `src/**/*.test.{ts,tsx}` ([`test` block](../../apps/web/vitest.config.ts#L8) in `vitest.config.ts`); the Vite router plugin is not loaded, and tests never import the generated tree.
- Screen tests build a minimal router around the page with `createMemoryHistory` and a `QueryClient` with `retry: false`, then render inside `QueryClientProvider` (see [`renderUpgrade`](../../apps/web/src/features/upgrade/UpgradePage.test.tsx#L16)). Override responses per test with `server.use(http.get(...))`.
- Both setups ([web `test-setup.ts`](../../apps/web/src/test-setup.ts#L1), [ui `test-setup.ts`](../../packages/ui/src/test-setup.ts#L19)) add jest-dom matchers, stub `ResizeObserver`, `scrollIntoView` and pointer-capture for Radix and cmdk, and wrap [`Element.prototype.matches`](../../apps/web/src/test-setup.ts#L49) to stop jsdom's recursion on `:popover-open`, which made popover tests take seconds. Do not remove that shim.
- With `userEvent`, existing tests use `userEvent.setup({ delay: null, pointerEventsCheck: 0 })` for Radix overlays.
- Pure helpers (`commandLint`, lineage `layout`) have plain unit tests next to them; kit components have tests beside their stories (`button`, `picker`, `command-palette`, `controls`).
- [`projectRole.test.tsx`](../../apps/web/src/features/shared/projectRole.test.tsx#L28) overrides the project-detail handler with a `viewer`, `developer` and `admin` role in turn and asserts each gated screen (Jobs, Run detail, Issues, Alerts, Environments, Settings) loses and regains its controls at the right role.
