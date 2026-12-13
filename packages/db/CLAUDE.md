# packages/db

Drizzle schema (`src/schema.ts`), migrations (`drizzle/`), seed (`src/seed.ts`).
Columns and relationships: [docs/generated/database.md](../../docs/generated/database.md).
Tenant boundary: [docs/code-map/auth-and-tenancy.md](../../docs/code-map/auth-and-tenancy.md).

- Change the schema, then `pnpm db:generate`, then read and edit the generated SQL, then
  `pnpm docs:gen` from the root. Migration files are numbered; give new ones a descriptive name.
- Expand → contract (docs/RELEASES.md rule 1). Adding a column: migrate before the API that reads
  it. Dropping a column: deploy the API that no longer reads it first, then migrate.
- A new tenant-owned table carries `workspace_id` and needs its RLS policy appended by hand to the
  generated SQL: `ENABLE ROW LEVEL SECURITY` plus
  `CREATE POLICY tenant … nullif(current_setting('app.workspace_id', true), '')::uuid`, copied from
  `drizzle/0016_github_app.sql`. Grants come from default privileges.
- Never store relative times ("18 min ago"); the API formats them from timestamps.
- Run `db:migrate` against your local database freely; against a shared stage only when asked.
  `drizzle-kit migrate` against Neon can exit 1 without applying; check
  `drizzle.__drizzle_migrations` and retry.
- The seed builds contract objects, so a contracts change can break `pnpm typecheck` here.
