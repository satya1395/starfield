import {
  AlertsPage,
  CompiledSql,
  FailingRows,
  IssueDetail,
  IssuesPage,
  SourceChecks,
  SourcesPage,
  TestDetail,
  TestsPage,
} from "@starfield/contracts";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { getSystemDb } from "../db";

/**
 * Route-group smoke test for quality.ts, added because the group had no test file. Signs
 * in as a seeded acme-data user (see roleGuards.test.ts) and hits every GET the group serves
 * against the seeded acme-analytics project, plus one 401 without a session. A test/source/issue
 * id is taken from that group's own list response rather than hardcoded, so the fixtures can
 * change without breaking this file.
 */
const app = createApp();
const base = "/api/workspaces/acme-data/projects/acme-analytics";

async function dbReachable() {
  try {
    await getSystemDb().execute("select 1");
    return true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

async function signIn(email: string) {
  const res = await app.request("/api/auth/dev-login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error(`dev login failed for ${email}: ${res.status}`);
  return cookie;
}

const OWNER = "uma@acme.com";
const get = (path: string, cookie?: string) =>
  app.request(path, cookie ? { headers: { cookie } } : undefined);

describe("quality routes", () => {
  it("401s without a session", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const res = await get(`${base}/tests`);
    expect(res.status).toBe(401);
  });

  it("gets tests, a test's detail/rows/sql, sources, a source's checks, issues, an issue's detail, and alerts", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const cookie = await signIn(OWNER);

    const testsRes = await get(`${base}/tests`, cookie);
    expect(testsRes.status).toBe(200);
    const tests = TestsPage.parse(await testsRes.json());
    expect(tests.tests.length).toBeGreaterThan(0);
    const testName = encodeURIComponent(tests.tests[0]?.name as string);

    const recent = await get(`${base}/tests/${testName}/recent`, cookie);
    expect(recent.status).toBe(200);
    TestDetail.parse(await recent.json());

    const rows = await get(`${base}/tests/${testName}/rows`, cookie);
    expect(rows.status).toBe(200);
    FailingRows.parse(await rows.json());

    const sql = await get(`${base}/tests/${testName}/sql`, cookie);
    expect(sql.status).toBe(200);
    CompiledSql.parse(await sql.json());

    const sourcesRes = await get(`${base}/sources`, cookie);
    expect(sourcesRes.status).toBe(200);
    const sources = SourcesPage.parse(await sourcesRes.json());
    expect(sources.sources.length).toBeGreaterThan(0);
    const sourceName = encodeURIComponent(sources.sources[0]?.name as string);

    const checks = await get(`${base}/sources/${sourceName}/checks`, cookie);
    expect(checks.status).toBe(200);
    SourceChecks.parse(await checks.json());

    const issuesRes = await get(`${base}/issues`, cookie);
    expect(issuesRes.status).toBe(200);
    const issues = IssuesPage.parse(await issuesRes.json());
    expect(issues.issues.length).toBeGreaterThan(0);
    const issueId = issues.issues[0]?.id as string;

    const issueDetail = await get(`${base}/issues/${issueId}`, cookie);
    expect(issueDetail.status).toBe(200);
    IssueDetail.parse(await issueDetail.json());

    const alerts = await get(`${base}/alerts`, cookie);
    expect(alerts.status).toBe(200);
    AlertsPage.parse(await alerts.json());
  });
});
