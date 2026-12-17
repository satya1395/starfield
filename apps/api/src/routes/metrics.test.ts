import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type MetricDetail, type MetricList, RUNNER_PROTOCOL_CURRENT } from "@starfield/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drainAlertEvaluations } from "../alerts/evaluate";
import { createApp } from "../app";
import { getSystemDb, schema } from "../db";
import { setOutboundForTests } from "../lib/outbound";

/**
 * Metrics against TEST_DATABASE_URL, in a workspace of their own. The example project's manifest
 * is uploaded the way a runner uploads it, two production builds are recorded through the runner's
 * results route, and the list and detail are read back:
 *
 * - run 1 builds everything;
 * - run 2 builds `orders`, but an error-level test on it fails, so `customers` (which reads
 *   `orders`) is skipped. Metrics on `orders` are failed_test; `new_customers`, on `customers`,
 *   is old_data and still true up to run 1.
 */
const WS = "metrics-test";
const OWNER = "metrics+owner@acme.com";
const app = createApp();
const jar: string[] = [];
let reachable = false;
let ids = { workspace: "", project: "", prod: "", job: "" };
const base = `/api/workspaces/${WS}/projects/shop`;
const fixture = readFileSync(
  resolve(__dirname, "../lib/__fixtures__/manifest.metrics.json"),
  "utf8",
);

const call = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? "GET",
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    headers: {
      cookie: jar.join("; "),
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    },
  });
  const set = res.headers.get("set-cookie");
  if (set) jar.push(set.split(";")[0] as string);
  return res;
};

/** A claimed production run, and a caller that speaks to the runner routes with its token. */
async function heldRun(number: number) {
  const token = randomBytes(24).toString("hex");
  const [run] = await getSystemDb()
    .insert(schema.runs)
    .values({
      workspaceId: ids.workspace,
      projectId: ids.project,
      number,
      jobId: ids.job,
      jobName: "Nightly",
      environmentId: ids.prod,
      status: "running",
      kind: "manual",
      trigger: "Manual · metrics test",
      commands: ["dbt build"],
      result: "",
      claimedAt: new Date(),
      startedAt: new Date(),
      runnerTokenHash: createHash("sha256").update(token).digest("hex"),
      runnerTokenExpiresAt: new Date(Date.now() + 3_600_000),
    })
    .returning();
  if (!run) throw new Error("could not create a run");
  return (path: string, body: string) =>
    app.request(`/api/runner/runs/${run.id}${path}`, {
      method: "POST",
      body,
      headers: {
        authorization: `Bearer ${token}`,
        "x-runner-protocol": String(RUNNER_PROTOCOL_CURRENT),
        "content-type": "application/json",
      },
    });
}

const result = (type: string, name: string, status: string, failures: number | null = null) => ({
  uniqueId: `${type}.acme_analytics.${name}`,
  type,
  name,
  status,
  executionMs: 10,
  rows: null,
  failures,
  message: status === "error" ? "Database Error\n  boom" : "",
});
const MODELS = ["stg_customers", "stg_orders", "stg_payments", "orders", "customers"];

beforeAll(async () => {
  try {
    await getSystemDb().execute("select 1");
    reachable = true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return;
  }
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, WS));
  await db
    .insert(schema.users)
    .values({ email: OWNER, name: "Metrics Owner" })
    .onConflictDoNothing();
  const login = await call("/api/auth/dev-login", { method: "POST", body: { email: OWNER } });
  if (login.status !== 200) throw new Error(`dev-login failed: ${login.status}`);
  const made = await call("/api/workspaces", {
    method: "POST",
    body: { name: "Metrics test", slug: WS, timezone: "UTC", joinPolicy: "invite" },
  });
  if (made.status !== 201) throw new Error(`could not create ${WS}: ${made.status}`);
  const [ws] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.slug, WS));
  const workspaceId = ws?.id as string;
  const [project] = await db
    .insert(schema.projects)
    .values({
      workspaceId,
      slug: "shop",
      name: "Shop",
      repoFullName: "acme/shop",
      ownerTeam: "Data",
    })
    .returning();
  const [conn] = await db
    .insert(schema.connections)
    .values({
      workspaceId,
      slug: "duckdb",
      name: "DuckDB",
      type: "Postgres",
      account: "acme",
      authMethod: "password",
    })
    .returning();
  const env = (slug: string, name: string, kind: "production" | "staging") => ({
    workspaceId,
    projectId: project?.id as string,
    connectionId: conn?.id as string,
    slug,
    name,
    kind,
    schema: "analytics",
  });
  const [prod] = await db
    .insert(schema.environments)
    .values([env("prod", "Production", "production"), env("staging", "Staging", "staging")])
    .returning();
  const [job] = await db
    .insert(schema.jobs)
    .values({
      workspaceId,
      projectId: project?.id as string,
      environmentId: prod?.id as string,
      slug: "nightly",
      name: "Nightly",
      commands: ["dbt build"],
      trigger: "daily",
      enabled: false,
    })
    .returning();
  ids = {
    workspace: workspaceId,
    project: project?.id as string,
    prod: prod?.id as string,
    job: job?.id as string,
  };

  const first = await heldRun(1);
  const ok1 = await first(
    "/results",
    JSON.stringify({
      step: 1,
      nodes: [
        ...MODELS.map((m) => result("model", m, "success")),
        result("test", "not_null_orders_amount", "pass", 0),
      ],
    }),
  );
  if (ok1.status !== 200) throw new Error(`results 1: ${ok1.status}`);
  const upload = await first("/artifacts/manifest.json", fixture);
  if (upload.status !== 200) throw new Error(`manifest: ${upload.status}`);
  // The test exists now; say which model it checks, as a manifest with tests would.
  await db
    .update(schema.tests)
    .set({ model: "orders" })
    .where(eq(schema.tests.name, "not_null_orders_amount"));

  const second = await heldRun(2);
  const ok2 = await second(
    "/results",
    JSON.stringify({
      step: 1,
      nodes: [
        ...["stg_customers", "stg_orders", "stg_payments", "orders"].map((m) =>
          result("model", m, "success"),
        ),
        result("test", "not_null_orders_amount", "fail", 214),
        result("model", "customers", "skipped"),
      ],
    }),
  );
  if (ok2.status !== 200) throw new Error(`results 2: ${ok2.status}`);
  // Both runs finished: run 1 cleanly, run 2 with a failed test. Health history reads finished
  // runs only.
  for (const [number, status] of [
    [1, "succeeded"],
    [2, "failed"],
  ] as const)
    await db
      .update(schema.runs)
      .set({ status, finishedAt: new Date() })
      .where(and(eq(schema.runs.projectId, ids.project), eq(schema.runs.number, number)));
});

afterAll(async () => {
  if (!reachable) return;
  await getSystemDb().delete(schema.workspaces).where(eq(schema.workspaces.slug, WS));
  await getSystemDb().delete(schema.users).where(eq(schema.users.email, OWNER));
});

describe("metrics", () => {
  it("stores the metrics of an uploaded manifest", async (ctx) => {
    if (!reachable) return ctx.skip();
    const rows = await getSystemDb()
      .select({ name: schema.metrics.name, formula: schema.metrics.formula })
      .from(schema.metrics)
      .where(eq(schema.metrics.projectId, ids.project));
    expect(rows.map((r) => r.name).sort()).toEqual([
      "average_order",
      "gross_sales",
      "net_sales",
      "new_customers",
      "orders_placed",
      "returned_sales",
    ]);
  });

  it("lists metrics worst first with their health", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await call(`${base}/metrics?env=prod`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as MetricList;
    expect(body.environment).toEqual({ slug: "prod", name: "Production" });
    expect(body.counts).toEqual({
      broken: 0,
      old_data: 1,
      failed_test: 5,
      test_warning: 0,
      healthy: 0,
    });
    expect(body.metrics.map((m) => [m.name, m.health.state])).toEqual([
      ["new_customers", "old_data"],
      ["average_order", "failed_test"],
      ["gross_sales", "failed_test"],
      ["net_sales", "failed_test"],
      ["orders_placed", "failed_test"],
      ["returned_sales", "failed_test"],
    ]);
    const gross = body.metrics.find((m) => m.name === "gross_sales");
    expect(gross).toEqual(
      expect.objectContaining({
        label: "Gross sales",
        models: ["orders"],
        health: {
          state: "failed_test",
          reason: "not_null_orders_amount failed on 214 rows.",
          lastBuild: expect.objectContaining({ id: "run_2", number: 2 }),
          trueUpTo: null,
        },
        history: [
          { run: 1, state: "healthy" },
          { run: 2, state: "failed_test" },
        ],
      }),
    );
    expect(body.metrics.find((m) => m.name === "new_customers")?.history).toEqual([
      { run: 1, state: "healthy" },
      { run: 2, state: "old_data" },
    ]);
  });

  it("shows a metric's definition, why it is old and its lineage", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await call(`${base}/metrics/new_customers`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as MetricDetail;
    expect(body).toEqual(
      expect.objectContaining({
        formula: "count(distinct customer_id)",
        timeDimension: "first_order",
        owner: "Growth",
        file: "models/marts/metrics.yml",
        models: ["customers"],
      }),
    );
    expect(body.health).toEqual({
      state: "old_data",
      reason: "not_null_orders_amount failed on 214 rows.",
      lastBuild: expect.objectContaining({ number: 2 }),
      trueUpTo: expect.objectContaining({ id: "run_1", number: 1 }),
    });
    expect(body.lineage.map((s) => [s.name, s.status])).toEqual([
      ["stg_customers", "ok"],
      ["stg_orders", "ok"],
      ["stg_payments", "ok"],
      ["orders", "ok"],
      ["customers", "skipped"],
    ]);
    expect(body.lineage.find((s) => s.name === "orders")?.problems).toEqual([
      { test: "not_null_orders_amount", status: "fail", rows: 214 },
    ]);
  });

  it("works out health per environment", async (ctx) => {
    if (!reachable) return ctx.skip();
    const body = (await (await call(`${base}/metrics?env=staging`)).json()) as MetricList;
    expect(body.counts.broken).toBe(6);
    expect(body.metrics[0]?.health.reason).toMatch(/has never built successfully in Staging\.$/);
  });

  it("keeps a failed test that shares its name with a model rebuilt after it", async (ctx) => {
    if (!reachable) return ctx.skip();
    // A singular test may be called after the model it checks. Run 3 fails it; run 4 rebuilds the
    // model with `dbt run`, which runs no tests. The failure still stands.
    const third = await heldRun(3);
    expect(
      (
        await third(
          "/results",
          JSON.stringify({ step: 1, nodes: [result("test", "stg_payments", "fail", 3)] }),
        )
      ).status,
    ).toBe(200);
    await getSystemDb()
      .update(schema.tests)
      .set({ model: "stg_payments" })
      .where(eq(schema.tests.name, "stg_payments"));
    const fourth = await heldRun(4);
    expect(
      (
        await fourth(
          "/results",
          JSON.stringify({ step: 1, nodes: [result("model", "stg_payments", "success")] }),
        )
      ).status,
    ).toBe(200);
    const body = (await (await call(`${base}/metrics/gross_sales`)).json()) as MetricDetail;
    const step = body.lineage.find((s) => s.name === "stg_payments");
    expect(step?.status).toBe("ok");
    expect(step?.problems).toEqual([{ test: "stg_payments", status: "fail", rows: 3 }]);
  });

  it("keeps the run history of a metric whose models left the graph", async (ctx) => {
    if (!reachable) return ctx.skip();
    await getSystemDb()
      .insert(schema.metrics)
      .values({
        workspaceId: ids.workspace,
        projectId: ids.project,
        name: "gone_metric",
        models: ["model.acme_analytics.gone"],
      });
    const body = (await (await call(`${base}/metrics`)).json()) as MetricList;
    const gone = body.metrics.find((m) => m.name === "gone_metric");
    expect(gone?.health.state).toBe("broken");
    expect(gone?.history.length).toBeGreaterThan(0);
    expect(new Set(gone?.history.map((p) => p.state))).toEqual(new Set(["broken"]));
    // Alone, as on its panel, it reads no node at all.
    const detail = (await (await call(`${base}/metrics/gone_metric`)).json()) as MetricDetail;
    expect(detail.history).toEqual(gone?.history);
    await getSystemDb()
      .delete(schema.metrics)
      .where(
        and(eq(schema.metrics.projectId, ids.project), eq(schema.metrics.name, "gone_metric")),
      );
  });

  it("reads a source's last load in the selected environment only", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    const source = "source.acme_analytics.stripe.payments";
    await db.insert(schema.models).values({
      workspaceId: ids.workspace,
      projectId: ids.project,
      name: "stripe.payments",
      uniqueId: source,
      materialization: "source",
    });
    // The trimmed manifest has no sources block, so ingestion dropped this edge; put it back.
    await db
      .update(schema.models)
      .set({ upstream: [source] })
      .where(and(eq(schema.models.projectId, ids.project), eq(schema.models.name, "stg_payments")));
    const shared = new Date("2026-12-09T05:48:00.000Z");
    await db.insert(schema.sources).values({
      workspaceId: ids.workspace,
      projectId: ids.project,
      name: "stripe.payments",
      loader: "Fivetran",
      lastLoadedAt: shared,
    });
    const step = async (env: string) => {
      const detail = (await (
        await call(`${base}/metrics/gross_sales?env=${env}`)
      ).json()) as MetricDetail;
      return detail.lineage.find((s) => s.name === "stripe.payments");
    };
    // Production contributes to lineage: the project's freshness is its freshness.
    expect((await step("prod"))?.loadedAt).toBe(shared.toISOString());
    // Staging does not, and has checked nothing itself.
    await db
      .update(schema.environments)
      .set({ contributesToLineage: false })
      .where(
        and(
          eq(schema.environments.projectId, ids.project),
          eq(schema.environments.slug, "staging"),
        ),
      );
    expect((await step("staging"))?.loadedAt).toBeNull();
    // Once staging checks freshness, it shows its own load.
    const [staging] = await db
      .select({ id: schema.environments.id })
      .from(schema.environments)
      .where(
        and(
          eq(schema.environments.projectId, ids.project),
          eq(schema.environments.slug, "staging"),
        ),
      );
    const [run] = await db
      .insert(schema.runs)
      .values({
        workspaceId: ids.workspace,
        projectId: ids.project,
        number: 50,
        jobName: "Freshness",
        environmentId: staging?.id as string,
        status: "succeeded",
        kind: "manual",
        trigger: "Manual · metrics test",
        commands: ["dbt source freshness"],
        result: "",
        startedAt: new Date(),
        finishedAt: new Date(),
      })
      .returning();
    const own = new Date("2026-12-10T07:00:00.000Z");
    await db.insert(schema.runResults).values({
      workspaceId: ids.workspace,
      runId: run?.id as string,
      step: 1,
      uniqueId: source,
      type: "source",
      name: "stripe.payments",
      status: "pass",
      maxLoadedAt: own,
    });
    expect((await step("staging"))?.loadedAt).toBe(own.toISOString());
  });

  it("answers 404 for a metric or an environment that does not exist", async (ctx) => {
    if (!reachable) return ctx.skip();
    expect((await call(`${base}/metrics/nope`)).status).toBe(404);
    expect((await call(`${base}/metrics?env=nope`)).status).toBe(404);
  });
});

describe("metric health alerts", () => {
  /** What webhook channels were sent, recorded instead of dialled. */
  const posted: Record<string, unknown>[] = [];
  beforeAll(() =>
    setOutboundForTests({
      resolve: async () => [{ address: "93.184.215.14", family: 4 }],
      send: async (req) => {
        posted.push(JSON.parse(req.body));
        return 200;
      },
    }),
  );
  afterAll(() => setOutboundForTests(null));

  /** Records a finished production run and returns what each rule delivered for it. */
  async function finished(number: number, nodes: unknown[], status: "succeeded" | "failed") {
    const runner = await heldRun(number);
    expect((await runner("/results", JSON.stringify({ step: 1, nodes }))).status).toBe(200);
    expect((await runner("/finish", JSON.stringify({ status, summary: "" }))).status).toBe(200);
    await drainAlertEvaluations();
    const db = getSystemDb();
    const [run] = await db
      .select({ id: schema.runs.id })
      .from(schema.runs)
      .where(and(eq(schema.runs.projectId, ids.project), eq(schema.runs.number, number)));
    const rows = await db
      .select({ rule: schema.alertDeliveries.rule, text: schema.alertDeliveries.text })
      .from(schema.alertDeliveries)
      .where(eq(schema.alertDeliveries.runId, run?.id as string));
    return Object.fromEntries(rows.map((r) => [r.rule, r.text]));
  }
  const tests = (status: string) => [
    result("test", "not_null_orders_amount", status, status === "pass" ? 0 : 1),
    result("test", "stg_payments", status, status === "pass" ? 0 : 1),
  ];

  it("sends when a run leaves a metric unhealthy, and only on the change once per issue", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    await db.insert(schema.channels).values([
      {
        workspaceId: ids.workspace,
        slug: "metric-alerts",
        name: "metrics@acme.com",
        kind: "email",
      },
      {
        workspaceId: ids.workspace,
        slug: "metric-hook",
        name: "Metric hook",
        kind: "webhook",
        target: "https://hooks.example.com/starfield",
      },
    ]);
    const rule = (slug: string, name: string, more: Record<string, unknown>) => ({
      workspaceId: ids.workspace,
      projectId: ids.project,
      slug,
      name,
      event: "metric_health",
      channelIds: ["metric-alerts"],
      ...more,
    });
    await db.insert(schema.alertRules).values([
      rule("metric-errors", "Metric errors", { severity: "error", throttle: "once per issue" }),
      rule("new-customers", "New customers", {
        severity: "any",
        throttle: "immediately",
        selector: "new_*",
        channelIds: ["metric-alerts", "metric-hook"],
      }),
    ]);

    // Everything builds and passes: the metrics recover, which sends nothing.
    expect(
      await finished(
        60,
        [...MODELS.map((m) => result("model", m, "success")), ...tests("pass")],
        "succeeded",
      ),
    ).toEqual({});

    // stg_orders fails, so everything after it is skipped and every metric is old data.
    const broken = [
      result("model", "stg_customers", "success"),
      result("model", "stg_payments", "success"),
      result("model", "stg_orders", "error"),
      result("model", "orders", "skipped"),
      result("model", "customers", "skipped"),
    ];
    const first = await finished(61, broken, "failed");
    expect(first["Metric errors"]).toMatch(/ went from Healthy to Old data \(\+5 more\)$/);
    expect(first["New customers"]).toBe("new_customers went from Healthy to Old data");
    // A webhook gets the metric's link and a key that stays the same from run to run, in the
    // payload it always had: the link's wording is for chat tools only.
    expect(posted).toHaveLength(1);
    expect(posted[0]).toEqual({
      id: "shop:new-customers:metric:prod:new_customers",
      key: "shop:new-customers:metric:prod:new_customers",
      severity: "error",
      title: "new_customers went from Healthy to Old data",
      body: "customers was skipped in run #61. True up to run #60. Nightly #61 · Production",
      url: expect.stringMatching(
        /\/w\/metrics-test\/p\/shop\/metrics\?env=prod&metric=new_customers$/,
      ),
      project: "Shop",
      rule: "New customers",
      sentAt: expect.any(String),
    });

    // The same failure again: no change, so "once per issue" stays quiet; "immediately" repeats.
    expect(await finished(62, broken, "failed")).toEqual({
      "New customers": "new_customers is still Old data",
    });

    // A run that reads none of the metrics' models says nothing new about them.
    expect(
      await finished(63, [result("model", "unrelated_model", "success")], "succeeded"),
    ).toEqual({});
  });

  it("compares with finished runs only, so a run still going cannot hide a change", async (ctx) => {
    if (!reachable) return ctx.skip();
    const healthy = [...MODELS.map((m) => result("model", m, "success")), ...tests("pass")];
    const broken = [
      result("model", "stg_orders", "error"),
      result("model", "orders", "skipped"),
      result("model", "customers", "skipped"),
    ];
    expect((await finished(64, healthy, "succeeded"))["Metric errors"]).toBeUndefined();
    // Run 65 reports the failure but is still going when run 66 reports it too and finishes.
    const running = await heldRun(65);
    expect((await running("/results", JSON.stringify({ step: 1, nodes: broken }))).status).toBe(
      200,
    );
    expect((await finished(66, broken, "failed"))["Metric errors"]).toMatch(
      / went from Healthy to Old data \(\+5 more\)$/,
    );
  });
});
