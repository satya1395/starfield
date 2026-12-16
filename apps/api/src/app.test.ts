import { describe, expect, it } from "vitest";
import { createApp } from "./app";

/**
 * Integration tests run against DATABASE_URL (local Docker or Neon). They are skipped when
 * the database is not reachable so unit-only CI stays green.
 */
const app = createApp();
const cookieJar: string[] = [];
const call = (path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      cookie: cookieJar.join("; "),
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
  });

async function dbReachable() {
  try {
    const { getDb } = await import("./db");
    await getDb().execute("select 1");
    return true;
  } catch (e) {
    // A configured test database must work; only an unconfigured one may skip.
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

describe("api", () => {
  it("reports health", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, service: "starfield-api" });
  });

  it("requires a session", async () => {
    const res = await app.request("/api/me");
    expect(res.status).toBe(401);
  });

  it("signs in a seeded user and reads tenant data", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const login = await call("/api/auth/dev-login", {
      method: "POST",
      body: JSON.stringify({ email: "uma@acme.com" }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    if (cookie) cookieJar.push(cookie);

    const me = await call("/api/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ user: { email: "uma@acme.com" } });

    const runs = await call("/api/workspaces/acme-data/projects/acme-analytics/runs?env=prod");
    expect(runs.status).toBe(200);
    const page = (await runs.json()) as { items: { number: number }[]; total: number };
    expect(page.total).toBeGreaterThan(5);
    expect(page.items[0]?.number).toBeGreaterThanOrEqual(4812);

    const forbidden = await call("/api/workspaces/nope");
    expect(forbidden.status).toBe(403);
  });
});
