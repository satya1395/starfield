#!/usr/bin/env node
// Apply the drizzle migrations to one stage, and prove they landed.
//
// `pnpm db:migrate` (drizzle-kit) against Neon sometimes exits 1 without applying anything, and
// sometimes applies everything and then exits 1 on the way out. Neither is a reason to fail a
// release, and neither is a reason to trust the exit code: the truth is the row count of
// `drizzle.__drizzle_migrations` against `packages/db/drizzle/meta/_journal.json`.
//
// Up to three attempts; after every attempt (whatever it exited with) the ledger is counted, and
// the script stops as soon as it matches the journal. It fails when the counts still differ after
// the last attempt, or when the database is *ahead* of the repo (a migration this commit does not
// know about — a stage deployed from a branch, or a rollback).
//
// Usage: DATABASE_URL=<owner connection string> node scripts/ci/migrate.mjs
// The connection string is never printed; only counts and migration tags are.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ATTEMPTS = 3;
const RETRY_DELAY_MS = 5_000;

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set (the stage's Neon owner connection string).");
  process.exit(1);
}

function journalTags() {
  const journal = JSON.parse(
    readFileSync(join(repoRoot, "packages/db/drizzle/meta/_journal.json"), "utf8"),
  );
  return journal.entries.map((e) => e.tag);
}

async function appliedCount() {
  // `pg` is a dependency of packages/db, resolved from there rather than installed again here.
  const dbRequire = createRequire(join(repoRoot, "packages/db/package.json"));
  const pg = await import(pathToFileURL(dbRequire.resolve("pg")).href);
  const Client = pg.default?.Client ?? pg.Client;
  const client = new Client({
    connectionString: databaseUrl,
    application_name: "starfield-release",
  });
  await client.connect();
  try {
    const { rows } = await client.query(
      "select count(*)::int as count from drizzle.__drizzle_migrations",
    );
    return Number(rows[0]?.count ?? 0);
  } catch (err) {
    // A stage that has never been migrated has no ledger table yet: that is zero, not an error.
    if (err?.code === "42P01") return 0;
    throw err;
  } finally {
    await client.end();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tags = journalTags();
console.log(`Journal: ${tags.length} migrations, newest ${tags[tags.length - 1] ?? "(none)"}.`);

// Any failure to reach the database is reported without the connection string, which carries the
// password: only the driver's code and message, never the URL.
async function countOrFail() {
  try {
    return await appliedCount();
  } catch (err) {
    console.error(
      `\nCould not read the migration ledger: ${err?.code ?? ""} ${err?.message ?? err}`.trim(),
    );
    process.exit(1);
  }
}

let applied = await countOrFail();
console.log(`Applied before: ${applied}.`);

for (let attempt = 1; attempt <= ATTEMPTS && applied !== tags.length; attempt++) {
  console.log(`\n=== drizzle-kit migrate, attempt ${attempt} of ${ATTEMPTS} ===`);
  const run = spawnSync("pnpm", ["db:migrate"], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });
  applied = await countOrFail();
  console.log(`Attempt ${attempt} exited ${run.status ?? "on a signal"}; applied now ${applied}.`);
  if (applied === tags.length) break;
  if (attempt < ATTEMPTS) await sleep(RETRY_DELAY_MS);
}

if (applied === tags.length) {
  console.log(`\nMigrations are up to date: ${applied} of ${tags.length}.`);
  process.exit(0);
}

if (applied > tags.length) {
  console.error(
    `\nThe database has ${applied} migrations and this commit knows ${tags.length}. ` +
      "It is ahead of the repo: do not deploy this commit over it.",
  );
  process.exit(1);
}

console.error(
  `\nAfter ${ATTEMPTS} attempts the database has ${applied} of ${tags.length} migrations ` +
    `(newest in the repo: ${tags[tags.length - 1]}). Not deploying.`,
);
process.exit(1);
