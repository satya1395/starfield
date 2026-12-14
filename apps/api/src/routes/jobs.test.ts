import { JobDetail, JobsPage } from "@starfield/contracts";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { getSystemDb } from "../db";

/**
 * Route-group smoke test for jobs.ts, added because the group had no test file. Signs in
 * as a seeded acme-data user (see roleGuards.test.ts) and hits every GET the group serves against
 * the seeded acme-analytics project, plus one 401 without a session.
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

/** Signs in as a seeded email and returns the cookie header for that user. */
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

describe("jobs routes", () => {
  it("401s without a session", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const res = await get(`${base}/jobs`);
    expect(res.status).toBe(401);
  });

  it("lists jobs and gets one job's detail", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const cookie = await signIn(OWNER);

    const list = await get(`${base}/jobs`, cookie);
    expect(list.status).toBe(200);
    const page = JobsPage.parse(await list.json());
    expect(page.jobs.length).toBeGreaterThan(0);

    const jobId = page.jobs[0]?.id as string;
    const detail = await get(`${base}/jobs/${jobId}`, cookie);
    expect(detail.status).toBe(200);
    JobDetail.parse(await detail.json());
  });
});
