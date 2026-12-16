/**
 * `pnpm docs:gen`: regenerates everything under docs/generated/ from the code.
 * Each generator runs from its own package so it resolves that package's dependencies.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
mkdirSync(join(root, "docs/generated"), { recursive: true });

const run = (cwd, cmd, args, env = {}) =>
  execFileSync(cmd, args, {
    cwd: join(root, cwd),
    stdio: "inherit",
    env: { ...process.env, ...env },
  });

run("packages/db", "node_modules/.bin/tsx", ["scripts/gen-erd.ts"]);
// NODE_ENV=test: the API's env module accepts an empty environment and nothing listens or connects.
run("apps/api", "node_modules/.bin/tsx", ["scripts/gen-routes.ts"], { NODE_ENV: "test" });
run(".", "node", ["scripts/docs/gen-modules.mjs"]);
