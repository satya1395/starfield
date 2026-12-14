import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { getSystemDb, schema } from "../db";

/**
 * Server-side paging for the workspace Connections screen and server-side filtering +
 * paging for the workspace Audit screen. Both used to ship the whole table to the browser and
 * filter/page it client-side; this covers that the new endpoints slice and filter in SQL instead
 * — the page, the total and the facets (`types`, `ownerTeams`, `expiringCount`) all come from the
 * server now.
 *
 * Needs TEST_DATABASE_URL (see apps/api/CLAUDE.md); skips without a reachable database.
 */

const WS = "new31-workspace";
const OWNER = "new31+owner@acme.com";

let reachable = false;
let app: ReturnType<typeof createApp>;

function session() {
  const jar: string[] = [];
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await app.request(path, {
      ...init,
      headers: {
        cookie: jar.join("; "),
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    const set = res.headers.get("set-cookie");
    if (set) jar.push(set.split(";")[0] as string);
    return res;
  };
  return {
    call,
    async signIn(email: string) {
      const res = await call("/api/auth/dev-login", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      if (res.status !== 200) throw new Error(`dev-login ${email} failed: ${res.status}`);
    },
  };
}

let workspaceId = "";

beforeAll(async () => {
  app = createApp();
  try {
    await getSystemDb().execute("select 1");
    reachable = true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return;
  }
  await getSystemDb()
    .insert(schema.users)
    .values({ email: OWNER, name: "Paging Owner" })
    .onConflictDoNothing();
  const s = session();
  await s.signIn(OWNER);
  const made = await s.call("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({
      name: "New31 workspace",
      slug: WS,
      timezone: "UTC",
      joinPolicy: "invite",
    }),
  });
  if (made.status !== 201) throw new Error(`could not create ${WS}: ${made.status}`);
  const db = getSystemDb();
  const [ws] = await db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, WS))
    .limit(1);
  if (!ws) throw new Error("workspace missing after create");
  workspaceId = ws.id;

  // Five connections spread across two types and two owner teams, one with a key expiring soon.
  const soon = new Date(Date.now() + 10 * 86_400_000);
  const farOut = new Date(Date.now() + 400 * 86_400_000);
  await db.insert(schema.connections).values([
    {
      workspaceId,
      slug: "n31-snow-a",
      name: "n31-snow-a",
      type: "Snowflake",
      account: "acct-a",
      authMethod: "Password",
      ownerTeam: "data-platform",
      keyExpiresAt: soon,
    },
    {
      workspaceId,
      slug: "n31-snow-b",
      name: "n31-snow-b",
      type: "Snowflake",
      account: "acct-b",
      authMethod: "Password",
      ownerTeam: "growth",
      keyExpiresAt: farOut,
    },
    {
      workspaceId,
      slug: "n31-bq-a",
      name: "n31-bq-a",
      type: "BigQuery",
      account: "acct-c",
      authMethod: "Service account",
      ownerTeam: "growth",
    },
    {
      workspaceId,
      slug: "n31-bq-b",
      name: "n31-bq-b",
      type: "BigQuery",
      account: "acct-d",
      authMethod: "Service account",
      ownerTeam: "data-platform",
    },
    {
      workspaceId,
      slug: "n31-bq-c",
      name: "n31-bq-c",
      type: "BigQuery",
      account: "acct-e",
      authMethod: "Service account",
      ownerTeam: "data-platform",
    },
  ]);

  // Six audit events: three tags, spread from just now to 40 days ago, one workspace-level and
  // one scoped to a project.
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000);
  await db.insert(schema.auditEvents).values([
    {
      workspaceId,
      actorLabel: "Uma Torres",
      tag: "RUN",
      text: "Started daily_build",
      projectSlug: "n31-project",
      source: "UI",
      createdAt: at(0),
    },
    {
      workspaceId,
      actorLabel: "Scheduler bot",
      tag: "RUN",
      text: "daily_build failed",
      projectSlug: "n31-project",
      source: "scheduler",
      createdAt: at(1),
    },
    {
      workspaceId,
      actorLabel: "P. Osei",
      tag: "ACCESS",
      text: "Changed a role",
      projectSlug: "workspace",
      source: "UI",
      createdAt: at(2),
    },
    {
      workspaceId,
      actorLabel: "Uma Torres",
      tag: "CONNECTION",
      text: "Tested n31-snow-a",
      projectSlug: "workspace",
      source: "UI",
      createdAt: at(3),
    },
    {
      workspaceId,
      actorLabel: "Terraform provider",
      tag: "SETTINGS",
      text: "Set default dbt version",
      projectSlug: "workspace",
      source: "api",
      createdAt: at(10),
    },
    {
      workspaceId,
      actorLabel: "Uma Torres",
      tag: "RUN",
      text: "Old run from last month",
      projectSlug: "n31-project",
      source: "UI",
      createdAt: at(40),
    },
  ]);
});

afterAll(async () => {
  if (!reachable) return;
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, WS));
  await db.delete(schema.users).where(eq(schema.users.email, OWNER));
});

describe("GET /api/workspaces/:workspace/connections-page", () => {
  it("pages the results and reports the total for the filtered set", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(OWNER);
    const page1 = await s.call(`/api/workspaces/${WS}/connections-page?pageSize=2&page=1`);
    expect(page1.status).toBe(200);
    const body1 = (await page1.json()) as {
      items: { id: string }[];
      total: number;
      page: number;
      pageSize: number;
    };
    expect(body1.total).toBe(5);
    expect(body1.items).toHaveLength(2);

    const page3 = await s.call(`/api/workspaces/${WS}/connections-page?pageSize=2&page=3`);
    const body3 = (await page3.json()) as { items: { id: string }[]; total: number };
    expect(body3.total).toBe(5);
    // 5 rows over pages of 2: the last page carries the remainder.
    expect(body3.items).toHaveLength(1);

    // No overlap between the pages.
    const ids = [...body1.items, ...body3.items].map((r) => r.id);
    expect(new Set(ids).size).toBe(3);
  });

  it("narrows by type, owner and expiring in SQL, without collapsing the facets", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(OWNER);

    const byType = await s.call(`/api/workspaces/${WS}/connections-page?type=BigQuery`);
    const typeBody = (await byType.json()) as { items: { type: string }[]; total: number };
    expect(typeBody.total).toBe(3);
    expect(typeBody.items.every((r) => r.type === "BigQuery")).toBe(true);

    const byOwner = await s.call(`/api/workspaces/${WS}/connections-page?owner=growth`);
    const ownerBody = (await byOwner.json()) as { items: { ownerTeam: string }[]; total: number };
    expect(ownerBody.total).toBe(2);
    expect(ownerBody.items.every((r) => r.ownerTeam === "growth")).toBe(true);

    const expiring = await s.call(`/api/workspaces/${WS}/connections-page?expiring=true`);
    const expiringBody = (await expiring.json()) as { items: { id: string }[]; total: number };
    expect(expiringBody.total).toBe(1);
    expect(expiringBody.items[0]?.id).toBe("n31-snow-a");

    // Facets are computed over the whole workspace, not the filtered page: even filtered down to
    // one type, both owner teams and both types still show up so the chips/picker don't collapse.
    const facets = (await (
      await s.call(`/api/workspaces/${WS}/connections-page?type=BigQuery`)
    ).json()) as {
      types: string[];
      ownerTeams: { id: string; count: number }[];
      expiringCount: number;
    };
    expect(new Set(facets.types)).toEqual(new Set(["Snowflake", "BigQuery"]));
    expect(new Set(facets.ownerTeams.map((o) => o.id))).toEqual(
      new Set(["data-platform", "growth"]),
    );
    expect(facets.expiringCount).toBe(1);
  });

  it("never returns a secret column", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(OWNER);
    const res = await s.call(`/api/workspaces/${WS}/connections-page`);
    const text = await res.text();
    expect(text).not.toContain("secretArn");
    expect(text).not.toContain("secret_arn");
  });
});

describe("GET /api/workspaces/:workspace/audit", () => {
  it("pages the results and reports the total", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(OWNER);
    // range=1y so every seeded event (including the 40-day-old one) is in scope.
    const page1 = await s.call(`/api/workspaces/${WS}/audit?range=1y&pageSize=2&page=1`);
    const body1 = (await page1.json()) as { events: { id: string }[]; total: number };
    expect(body1.total).toBe(6);
    expect(body1.events).toHaveLength(2);

    const page3 = await s.call(`/api/workspaces/${WS}/audit?range=1y&pageSize=2&page=3`);
    const body3 = (await page3.json()) as { events: { id: string }[]; total: number };
    expect(body3.events).toHaveLength(2);
    const ids = [...body1.events, ...body3.events].map((e) => e.id);
    expect(new Set(ids).size).toBe(4);
  });

  it("filters by tag, date range and free text in SQL", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(OWNER);

    const byTag = await s.call(`/api/workspaces/${WS}/audit?range=1y&tag=ACCESS`);
    const tagBody = (await byTag.json()) as { events: { tag: string }[]; total: number };
    expect(tagBody.total).toBe(1);
    expect(tagBody.events[0]?.tag).toBe("ACCESS");

    // The 40-day-old event falls outside every range except 1y.
    const range30d = await s.call(`/api/workspaces/${WS}/audit?range=30d`);
    const range30dBody = (await range30d.json()) as { total: number };
    expect(range30dBody.total).toBe(5);
    const range1y = await s.call(`/api/workspaces/${WS}/audit?range=1y`);
    const range1yBody = (await range1y.json()) as { total: number };
    expect(range1yBody.total).toBe(6);

    const byText = await s.call(
      `/api/workspaces/${WS}/audit?range=1y&q=${encodeURIComponent("scheduler")}`,
    );
    const textBody = (await byText.json()) as { events: { actor: string }[]; total: number };
    expect(textBody.total).toBe(1);
    expect(textBody.events[0]?.actor).toBe("Scheduler bot");

    // q also matches the project slug, not just actor and text.
    const byProject = await s.call(
      `/api/workspaces/${WS}/audit?range=1y&q=${encodeURIComponent("n31-project")}`,
    );
    const projectBody = (await byProject.json()) as { total: number };
    expect(projectBody.total).toBe(3);
  });
});
