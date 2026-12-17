# Contributing

Contributions are welcome: bug reports, fixes, and the items in [ROADMAP.md](ROADMAP.md). There is
no fixed release schedule; a pull request is reviewed when it arrives.

## Before you start

- For anything larger than a fix, open an issue first and say what you intend. It saves you
  building something that does not fit.
- Read the map for the area you are changing in `docs/code-map/`. Each one traces a flow through
  the code with links to the functions.

## Setting up

```bash
corepack enable
pnpm install
docker compose up -d
cp .env.example .env
pnpm db:migrate && pnpm db:seed
pnpm dev
```

## What a pull request needs

- `pnpm verify` passes (lint, typecheck, tests, build). API tests need `TEST_DATABASE_URL`; the
  value in `.env.example` points at the Docker Postgres. The test that compiles a metric skips until
  you run `uv sync --directory apps/api/metric-compiler`.
- A test for the behaviour you changed. For anything that touches workspace data, a test that a
  second workspace cannot see it.
- `pnpm docs:gen` if you changed the schema, added or moved a route, or changed imports between
  folders, with the result committed.
- One change per pull request, with a description of what it does and how you checked it.

## Rules the codebase holds to

- **Workspace data is read inside `withTenant`.** The owner connection (`getSystemDb`) is for the few
  paths that run before the workspace is known; each use says why.
- **Schema changes are expand, then contract.** Add a column in one release; drop one only after
  the code that read it is gone. Migrations never roll back.
- **Secrets are references.** A connection row stores where a credential lives, never the
  credential. Nothing secret is returned to the browser.
- **The runner protocol is versioned.** A change to what runners send or receive adds a protocol
  version; the API serves the previous one for a full run window.

## Reporting a security problem

Please do not open a public issue. See [SECURITY.md](SECURITY.md).

## License

By contributing you agree that your contribution is licensed under Apache-2.0, the license of
this project.
