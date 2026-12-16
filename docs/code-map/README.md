# Code maps

How each part of starfield works in code: the flow, which function does each step, which rows it
writes, and where to change things. They are the companion to the "why" docs
([ARCHITECTURE](../ARCHITECTURE.md), [SECURITY](../SECURITY.md), [GITHUB-APP](../GITHUB-APP.md),
[OPERATIONS](../OPERATIONS.md)), not a replacement.

| Map | Covers |
|---|---|
| [runs.md](runs.md) | Trigger → queue → runner launch and claim → dbt → results, artifacts, finish, lost-run sweep |
| [auth-and-tenancy.md](auth-and-tenancy.md) | Sign-in, sessions, roles and guards, `withTenant` and RLS, invitations, plan limits |
| [github.md](github.md) | App install and linking, webhooks, PR and merge runs, CI environment, check runs |
| [jobs-scheduling-alerts.md](jobs-scheduling-alerts.md) | Project/environment/job model, connections, scheduler, quality, models, upgrade report, alerts |
| [web-app.md](web-app.md) | Routes, data fetching and the contract boundary, mocks, UI kit and theming |
| [infra-and-deploy.md](infra-and-deploy.md) | CDK stacks, images and digests, CI workflows, secrets sync, drift check |

Generated references sit next door in [../generated/](../generated/): database schema, API routes,
module and stack graphs.

## Keeping them true

- Every code link names its symbol and a line: [`createRun`](../../apps/api/src/routes/runs.ts#L44).
  `pnpm docs:check` fails on a link to a missing file and warns when the symbol has moved;
  `node scripts/docs/check.mjs --no-gen --fix` moves the anchors.
- Change a flow, update its map in the same change.
