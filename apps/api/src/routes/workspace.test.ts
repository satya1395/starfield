import { ConnectionsPage, Me } from "@starfield/contracts";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { getSystemDb } from "../db";

/**
 * Route-group smoke test for workspace.ts, added because the group had no test file.
 * Signs in as a seeded acme-data user (see roleGuards.test.ts) and hits every GET the group
 * serves against the seeded acme-data workspace, plus one 401 without a session. A few of this
 * group's routes have no `@starfield/contracts` schema (see docs/generated/api-routes.md) — those
 * are just checked for a 200 and a JSON object body.
 */
const app = createApp();
const base = "/api/workspaces/acme-data";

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

async function expectJsonObject(res: Response) {
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(typeof body).toBe("object");
  expect(body).not.toBeNull();
}

describe("workspace routes", () => {
  it("401s without a session", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const res = await get(base);
    expect(res.status).toBe(401);
  });

  it("gets the current user", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const cookie = await signIn(OWNER);
    const res = await get("/api/me", cookie);
    expect(res.status).toBe(200);
    Me.parse(await res.json());
  });

  it("gets the workspace and its channels, teams, members and notifications", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const cookie = await signIn(OWNER);
    await expectJsonObject(await get(base, cookie));
    await expectJsonObject(await get(`${base}/channels`, cookie));
    await expectJsonObject(await get(`${base}/teams`, cookie));
    await expectJsonObject(await get(`${base}/members`, cookie));
    await expectJsonObject(await get(`${base}/notifications`, cookie));
  });

  it("gets connections and the paged connections list", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const cookie = await signIn(OWNER);
    await expectJsonObject(await get(`${base}/connections`, cookie));

    // A connection with no credentials (the sample project's built-in DuckDB is one,
    // written with `authMethod: "None"`) must not make the paged list fail contract parsing.
    // Inserted here so the regression holds on any database, not only one that ran the sample.
    const { eq } = await import("drizzle-orm");
    const { schema } = await import("../db");
    const db = getSystemDb();
    const [ws] = await db
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.slug, "acme-data"))
      .limit(1);
    if (!ws) throw new Error("seed workspace acme-data is missing");
    await db
      .insert(schema.connections)
      .values({
        workspaceId: ws.id,
        slug: "new63-noauth",
        name: "new63 no-auth duckdb",
        type: "DuckDB",
        account: "local file",
        authMethod: "None",
        secretArn: "local://new63",
        details: { type: "DuckDB", database: "" },
      })
      .onConflictDoNothing();
    try {
      const page = await get(`${base}/connections-page`, cookie);
      expect(page.status).toBe(200);
      const parsed = ConnectionsPage.parse(await page.json());
      expect(parsed.items.some((r) => r.auth === "None")).toBe(true);
    } finally {
      await db.delete(schema.connections).where(eq(schema.connections.slug, "new63-noauth"));
    }
  });
});
