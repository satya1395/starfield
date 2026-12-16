# apps/web

The console SPA: Vite + React, TanStack Router file routes, TanStack Query, zustand for a few UI
preferences. Map: [docs/code-map/web-app.md](../../docs/code-map/web-app.md). Kit rules:
[packages/ui/CLAUDE.md](../../packages/ui/CLAUDE.md).

## Commands

- `pnpm --filter @starfield/web typecheck`, not bare `tsc`: `src/routeTree.gen.ts` is generated
  (`tsr generate`, gitignored) and a fresh checkout has none.
- `pnpm --filter @starfield/web test`. Local preview: web on :5173 proxies `/api` to the API on :8787.
- Mock mode (no API) needs `VITE_API_MOCK=true` and `public/mockServiceWorker.js` (gitignored;
  `pnpm --filter @starfield/web msw:init` recreates it).

## Conventions

- Every URL and query key lives in `src/lib/api/queries.ts`, keyed `[resource, workspace, project, …]`
  so mutations invalidate by prefix. A route loader calls `ensureQueryData(xQuery(...))` and the
  page calls `useSuspenseQuery(xQuery(...))` with the same arguments, or the page fetches twice.
- Responses are parsed at runtime with the zod schema from `@starfield/contracts`
  (`api(path, schema)` in `src/lib/api/client.ts`); there are no generated client types. A 401
  redirects to sign-in. There is no global error toast: each mutation handles its own error.
- Screen state lives in the URL. New params go in the route's zod search schema; feature pages
  take values and `onX` callbacks as props and do not call `useSearch`/`useParams`. Project screens
  extend `projectSearch` and navigate through `useProjectNav` so the environment scope carries over.
  A link's search fields go in `go(path, { search })`: a `?` inside the path is escaped and lost.
- A new workspace section needs an entry in `workspaceNav` and a `case` in
  `src/routes/w.$workspace._ws.$section.tsx`; a missing case silently renders the settings page.
- Poll only small status endpoints and only while something is in flight (`useActiveRuns`,
  `useRunStatus`), then refetch the full screen once. Tabs, drawers and pickers load their own
  data behind `enabled`.
- The web app does not check permissions itself; the API refuses. Do not import `can()` from
  contracts to hide controls unless that is the change being asked for.

## Tests

- MSW runs with `onUnhandledRequest: "error"`: mock every endpoint a component calls.
- Keep the `Element.prototype.matches` shim in `src/test-setup.ts`; without it each popover mount
  takes about 5 s under jsdom.
- Screen tests build a small memory router with `retry: false` (see `UpgradePage.test.tsx`).
