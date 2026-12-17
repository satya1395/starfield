import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  LineageGraph,
  ModelColumns,
  ModelDetail,
  ModelRuns,
  ModelSql,
  NodeStatus,
} from "@starfield/contracts";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";

/**
 * Lineage and Model detail against TEST_DATABASE_URL: ingest the acme manifest into the seeded
 * project the way a production run's upload does, record one build of `orders`, then read both
 * screens' endpoints back as the seeded admin.
 */
const app = createApp();
const cookies: string[] = [];
const base = "/api/workspaces/acme-data/projects/acme-analytics";
const get = async <T>(path: string) => {
  const res = await app.request(path, { headers: { cookie: cookies.join("; ") } });
  return { status: res.status, body: (await res.json()) as T };
};

async function dbReachable() {
  try {
    const { getDb } = await import("../db");
    await getDb().execute("select 1");
    return true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

/** Ingests the fixture manifest into acme-analytics and records one production build of orders. */
async function prepare() {
  const { and, desc, eq, inArray } = await import("drizzle-orm");
  const { getSystemDb, schema, withTenant } = await import("../db");
  const { ingestManifest, parseManifest } = await import("../lib/manifest");
  const db = getSystemDb();
  const [ws] = await db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, "acme-data"))
    .limit(1);
  if (!ws) throw new Error("seed workspace acme-data is missing");
  const [project] = await db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, ws.id), eq(schema.projects.slug, "acme-analytics")))
    .limit(1);
  if (!project) throw new Error("seed project acme-analytics is missing");
  const [run] = await db
    .select({
      id: schema.runs.id,
      number: schema.runs.number,
      environmentId: schema.runs.environmentId,
    })
    .from(schema.runs)
    .innerJoin(schema.environments, eq(schema.environments.id, schema.runs.environmentId))
    .where(
      and(
        eq(schema.runs.projectId, project.id),
        eq(schema.environments.slug, "prod"),
        inArray(schema.runs.status, ["succeeded", "warning", "failed"]),
      ),
    )
    .orderBy(desc(schema.runs.number))
    .limit(1);
  if (!run) throw new Error("seed has no finished production run");
  const fixture = (name: string) =>
    JSON.parse(readFileSync(resolve(__dirname, "../lib/__fixtures__", name), "utf8"));
  const parsed = parseManifest(fixture("manifest.acme.json"), fixture("catalog.acme.json"));
  const result = await withTenant(ws.id, async () => {
    const r = await ingestManifest({
      workspaceId: ws.id,
      projectId: project.id,
      environmentId: run.environmentId,
      parsed,
      authoritative: true,
    });
    const tdb = (await import("../db")).getDb();
    await tdb
      .delete(schema.runResults)
      .where(and(eq(schema.runResults.runId, run.id), eq(schema.runResults.name, "orders")));
    await tdb.insert(schema.runResults).values({
      workspaceId: ws.id,
      runId: run.id,
      step: 1,
      uniqueId: "model.acme_analytics.orders",
      type: "model",
      name: "orders",
      status: "success",
      executionMs: 3100,
      rows: 99,
      message: "OK",
    });
    return r;
  });
  return { run, result };
}

describe("the history note", () => {
  const note = async (...statuses: NodeStatus[]) => {
    const { historyNote } = await import("./models");
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1 + i, 12));
    return historyNote(statuses.map((status, i) => ({ status, at: at(i) })));
  };

  it("describes the latest outcome and the streak it belongs to", async () => {
    expect(await note()).toBe("No builds recorded in this environment yet.");
    expect(await note("ok", "ok")).toBe("2 clean builds.");
    // Recovered: not failing any more.
    expect(await note("fail", "ok", "ok")).toBe("2 clean builds since the last problem.");
    // A new failure dates from itself, not from the old incident.
    expect(await note("fail", "ok", "fail", "fail")).toBe("Failing since Jan 3.");
    expect(await note("warn", "warn", "fail")).toBe("Failing since Jan 3.");
    // A skipped build did not run the node: it neither ends the streak nor hides it.
    expect(await note("ok", "fail", "skipped", "fail", "skipped")).toBe("Failing since Jan 2.");
    expect(await note("skipped")).toBe("Skipped in every recent build.");
  });
});

describe("lineage and model detail", () => {
  it("serves the ingested graph and the model's tabs", { timeout: 120_000 }, async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const { run, result } = await prepare();
    expect(result.upserted).toBe(9);

    const login = await app.request("/api/auth/dev-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "uma@acme.com" }),
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    if (cookie) cookies.push(cookie);

    // --- Lineage: nodes and edges exactly as the manifest has them.
    const lineage = await get<LineageGraph>(`${base}/lineage?env=prod`);
    expect(lineage.status).toBe(200);
    const g = lineage.body;
    expect(g.nodes.map((n) => n.id).sort()).toEqual([
      "customers",
      "orders",
      "raw_customers",
      "raw_orders",
      "raw_payments",
      "stg_customers",
      "stg_orders",
      "stg_payments",
      "stripe.payments",
    ]);
    // Seeded fixture-only models are gone: production's manifest is the project's shape.
    expect(g.nodes.some((n) => n.id === "fct_orders")).toBe(false);
    expect(g.counts).toMatchObject({ nodes: 9, models: 5, seeds: 3, sources: 1 });
    expect(g.edges).toContainEqual({ from: "stg_orders", to: "orders" });
    expect(g.edges).toContainEqual({ from: "raw_payments", to: "stg_payments" });
    expect(g.edges).toContainEqual({ from: "stripe.payments", to: "stg_payments" });
    const orders = g.nodes.find((n) => n.id === "orders");
    expect(orders).toMatchObject({
      kind: "model",
      materialization: "table",
      rows: 99,
      hasTests: true,
    });
    expect(g.nodes.find((n) => n.id === "raw_orders")?.kind).toBe("seed");
    expect(g.lastRun?.number).toBe(run.number);

    // --- Model detail header, decision strip, facts and neighbours.
    const detail = await get<ModelDetail>(`${base}/models/orders?env=prod`);
    expect(detail.status).toBe(200);
    const d = detail.body;
    expect(d).toMatchObject({
      id: "orders",
      kind: "model",
      folder: "marts",
      path: "models/marts/orders.sql",
      schema: "prod",
      owner: "Analytics Engineering",
      tags: ["nightly"],
      selector: "+orders",
    });
    expect(d.github).toMatch(/^https:\/\/github\.com\/.+\/models\/marts\/orders\.sql$/);
    expect(d.decision.run?.number).toBe(run.number);
    expect(d.decision.title).toMatch(/99 rows/);
    expect(d.facts.find((f) => f.key === "Rows")?.value).toBe("99");
    expect(d.neighbours).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "stg_orders", direction: "upstream" }),
        expect.objectContaining({ id: "stg_payments", direction: "upstream" }),
      ]),
    );
    expect(d.neighbours.some((n) => n.direction === "downstream")).toBe(false);
    expect(d.history.at(-1)).toEqual({ number: run.number, status: "ok" });
    expect(d.counts.columns).toBe(6);

    // A parent knows its children through `upstream @>` in SQL.
    const stg = await get<ModelDetail>(`${base}/models/stg_orders?env=prod`);
    expect(
      stg.body.neighbours.filter((n) => n.direction === "downstream").map((n) => n.id),
    ).toEqual(["customers", "orders"]);

    // --- Tabs, each its own small payload.
    const columns = await get<ModelColumns>(`${base}/models/orders/columns`);
    expect(columns.status).toBe(200);
    expect(
      columns.body.columns.find((c) => c.name === "customer_id")?.tests.map((t) => t.label),
    ).toEqual(["not_null", "relationships → customers"]);
    expect(columns.body.columns.find((c) => c.name === "amount")?.type).toBe("DECIMAL(18,3)");
    expect(columns.body.untested).toBe(3);

    const runs = await get<ModelRuns>(`${base}/models/orders/runs?env=prod&page=1`);
    expect(runs.status).toBe(200);
    expect(runs.body.rows[0]).toMatchObject({
      number: run.number,
      status: "ok",
      rows: 99,
      durationMs: 3100,
    });
    expect(runs.body.page).toBe(1);

    const sqlTab = await get<ModelSql>(`${base}/models/orders/sql`);
    expect(sqlTab.status).toBe(200);
    expect(sqlTab.body.path).toBe("models/marts/orders.sql");
    expect(sqlTab.body.source).toContain("{{ ref('stg_orders') }}");
    expect(sqlTab.body.compiled).toContain('"analytics"."prod"."stg_orders"');

    // --- Unknown nodes are 404s, not empty payloads.
    expect((await get(`${base}/models/nope`)).status).toBe(404);
    expect((await get(`${base}/models/nope/sql`)).status).toBe(404);
  });

  it("refuses an anonymous caller", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const res = await app.request(`${base}/lineage?env=prod`);
    expect(res.status).toBe(401);
  });
});
