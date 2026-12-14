import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * API tests run only against TEST_DATABASE_URL (local Docker Postgres or a throwaway branch),
 * never against the DATABASE_URL a developer points at a live stage: the runner-protocol test
 * claims and finishes queued runs, which would hijack real ones.
 */
const dotenv = resolve(process.cwd(), "../../.env");
try {
  for (const line of readFileSync(dotenv, "utf8").split("\n")) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m?.[1] && process.env[m[1]] === undefined) process.env[m[1]] = m[2] ?? "";
  }
} catch {}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://unreachable.invalid/skip";
// Both pools on the test database: a DB_APP_URL from .env would point tenant transactions at a
// live stage while the system pool reads the test one. rls.test.ts builds its own app-role URL.
process.env.DB_APP_URL = "";
process.env.SCHEDULER = "false";
process.env.RUNNER_LAUNCH = "poll";
// CI has no .env: the only settings without defaults, and the dev login the tests sign in with.
process.env.SESSION_SECRET ??= "test-session-secret-not-for-any-real-stage-0000";
process.env.RUNNER_TOKEN ??= "test-runner-token";
process.env.AUTH_DEV_LOGIN = "true";
// The suite exercises the limited plan's rules, so workspaces made in tests start on it.
process.env.NEW_WORKSPACE_PLAN = "trial";
process.env.NODE_ENV = "test";
// A throwaway GitHub App: tests sign real JWTs with a key made here and never leave the process,
// because every call to GitHub goes through `setGithubFetchForTests`. A stage's own key and slug
// from .env must not leak into a test run.
process.env.GITHUB_APP_ID = "1";
process.env.GITHUB_APP_SLUG = "starfield-test";
process.env.GITHUB_APP_CLIENT_ID = "Iv1.test";
process.env.GITHUB_APP_CLIENT_SECRET = "test-client-secret";
process.env.GITHUB_APP_PRIVATE_KEY_FILE = "";
process.env.GITHUB_APP_PRIVATE_KEY_B64 = Buffer.from(
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey,
).toString("base64");
process.env.GITHUB_WEBHOOK_SECRET ||= "test-github-webhook-secret";

// A configured test database that cannot be reached is a failure, not a skip: otherwise CI
// passes with every database test silently skipped.
if (process.env.TEST_DATABASE_URL) {
  const { probeDb } = await import("@starfield/db");
  try {
    await probeDb(process.env.TEST_DATABASE_URL);
  } catch (e) {
    throw new Error(
      `TEST_DATABASE_URL is set but not reachable: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

// The request log would print one line per test request; tests that want it install their own sink.
import("./lib/requestLog").then((m) => m.setRequestLogSinkForTests(() => {}));

// A finished run schedules an alert evaluation for after the response is sent; a test
// that then deletes its workspace in afterAll/afterEach would otherwise race it, printing a
// foreign-key error. Every test file's own teardown runs after this drain, so it can delete
// fixtures without waiting on the evaluation itself.
// The import is deferred to inside the hook (not done here at setup time) so it does not force
// `../db` and `./env` to load before a test file's own `beforeAll` has set env vars env.ts only
// reads once, at import time (see auth/callback.test.ts).
const { afterEach } = await import("vitest");
afterEach(async () => {
  const { drainAlertEvaluations } = await import("./alerts/evaluate");
  await drainAlertEvaluations();
});
