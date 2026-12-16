# starfield

Self-hosted dbt platform. pnpm + Turborepo monorepo: Vite/React console (`apps/web`), Hono API on
Node 22 (`apps/api`), Python dbt runner on Fargate (`apps/runner`), Drizzle/Postgres
(`packages/db`), zod contracts shared by web and API (`packages/contracts`), AWS CDK (`infra/cdk`).
Contributor workflow: [CONTRIBUTING.md](CONTRIBUTING.md).

Folders with their own `CLAUDE.md` add rules for that area; read the one for the code you touch.

## Find your way before reading code

Open the one map you need instead of exploring the codebase:

| Question | Read |
|---|---|
| How does a run go from trigger to result? | [docs/code-map/runs.md](docs/code-map/runs.md) |
| Sessions, roles, tenant scope, RLS, trial limits | [docs/code-map/auth-and-tenancy.md](docs/code-map/auth-and-tenancy.md) |
| GitHub App installs, webhooks, check runs | [docs/code-map/github.md](docs/code-map/github.md) |
| Jobs, environments, scheduler, quality, alerts | [docs/code-map/jobs-scheduling-alerts.md](docs/code-map/jobs-scheduling-alerts.md) |
| Console routes, data fetching, UI kit | [docs/code-map/web-app.md](docs/code-map/web-app.md) |
| CDK stacks, CI, images, secrets | [docs/code-map/infra-and-deploy.md](docs/code-map/infra-and-deploy.md) |
| Which table has which column | [docs/generated/database.md](docs/generated/database.md) |
| Which file serves an endpoint, which contract it parses | [docs/generated/api-routes.md](docs/generated/api-routes.md) |
| What imports what; which files are hubs | [docs/generated/modules.md](docs/generated/modules.md) |
| Why it is built this way | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| How to deploy, stages, secrets | [docs/OPERATIONS.md](docs/OPERATIONS.md), [docs/RELEASES.md](docs/RELEASES.md) |
| Tenant boundary, runner auth | [docs/SECURITY.md](docs/SECURITY.md) |

Read a section, not a whole doc: the long ones (GITHUB-APP, OPERATIONS, SECURITY) are organised by heading.

## Commands

- `pnpm verify` runs lint, typecheck, test and build. Before pushing, at least run `pnpm lint` and
  the repo-wide `pnpm typecheck` (CI fails before images build otherwise; the seed script builds
  contract objects too).
- API tests need `TEST_DATABASE_URL` and skip without it. Stop any local runner before `pnpm test`:
  the protocol test claims its own run.
- `pnpm docs:gen` after changing `packages/db/src/schema.ts`, adding or moving an API route, or
  changing imports between folders; commit the result. `pnpm docs:check` fails when generated docs
  are stale or a code-map link is broken; `node scripts/docs/check.mjs --no-gen --fix` repairs line
  anchors that drifted.

## Working rules

- Commit only when asked. Never commit `.env*`, `secrets/`, or `*.pem`, and never print their values.
- Verify changes locally: `docker compose up -d` (Postgres on :5433), `pnpm db:migrate && pnpm db:seed`,
  then `pnpm dev` (web on :5173, API on :8787) and, for runner changes, `pnpm dev:runner` against the
  example dbt project. Infrastructure changes are verified with `pnpm cdk:synth` and the synth tests.
- Never `cdk deploy --all` on a live stage (it can empty the app secret). Deploy app stacks by
  name with `--exclusively`; sync secrets with `pnpm secrets:sync -- --stage <stage>`, never by
  sourcing env files. Procedure: docs/OPERATIONS.md "Deploying".
- Schema changes are expand → contract (docs/RELEASES.md rule 1): add columns before the API reads
  them; drop them only after the API that stops reading them is deployed.
- A screen, form, drawer or nav change starts as a sketch or screenshot in the pull request, so the
  layout is agreed before review of the code; bug fixes and copy fixes are exempt.
- When you change a flow described in a code map, update that map in the same change.
