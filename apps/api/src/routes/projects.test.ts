import { ProjectDetail, SearchIndex } from "@starfield/contracts";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { getSystemDb } from "../db";

/**
 * Route-group smoke test for projects.ts, added because the group had no test file.
 * Signs in as a seeded acme-data user (see roleGuards.test.ts) and hits every GET the group
 * serves against the seeded acme-analytics project, plus one 401 without a session.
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

describe("projects routes", () => {
  it("401s without a session", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const res = await get(base);
    expect(res.status).toBe(401);
  });

  it("gets project detail", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const cookie = await signIn(OWNER);
    const res = await get(base, cookie);
    expect(res.status).toBe(200);
    ProjectDetail.parse(await res.json());
  });

  it("gets the project search index", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const cookie = await signIn(OWNER);
    const res = await get(`${base}/search-index`, cookie);
    expect(res.status).toBe(200);
    const index = SearchIndex.parse(await res.json());
    expect(index.tests.map((t) => t.name)).toContain("not_null_orders_customer_id");
    expect(index.sources.map((s) => s.name)).toContain("stripe.payments");
  });

  it("lists only the project's own tests and sources", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const cookie = await signIn(OWNER);
    const other = base.replace("acme-analytics", "finance-dw");
    const index = SearchIndex.parse(await (await get(`${other}/search-index`, cookie)).json());
    expect(index.tests).toEqual([]);
    expect(index.sources).toEqual([]);
  });
});
