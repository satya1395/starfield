import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEFAULT_AGENT_RULE,
  type MetricDetail,
  type MetricList,
  type MetricPanelSql,
  type MetricSql,
  RUNNER_PROTOCOL_CURRENT,
} from "@starfield/contracts";
import { and, desc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drainAlertEvaluations } from "../alerts/evaluate";
import { createApp } from "../app";
import { currentWorkspaceId, getSystemDb, schema } from "../db";
import { metricCompilerInstalled, stopMetricCompiler } from "../lib/metricCompiler";
import { setOutboundForTests } from "../lib/outbound";

/** The workspace whose transaction was open at each compile: none may be, it holds a connection. */
const compiledInside: (string | null)[] = [];
/** Set to make the compiler fail the way it does when it is missing, busy or late. */
let compilerDown = false;
vi.mock("../lib/metricCompiler", async (original) => {
  const real = await original<typeof import("../lib/metricCompiler")>();
  return {
    ...real,
    compileMetric: (o: Parameters<typeof real.compileMetric>[0]) => {
      compiledInside.push(currentWorkspaceId());
      if (compilerDown) return Promise.reject(new real.CompilerUnavailable("down for a test"));
      return real.compileMetric(o);
    },
  };
});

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

describe("API tokens and the MCP server", () => {
  let token = "";
  const mcp = (body: unknown, headers: Record<string, string> = {}, bearer = token) =>
    app.request("/api/mcp", {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        ...headers,
      },
    });
  let seq = 0;
  const rpc = async (method: string, params?: unknown) => {
    const res = await mcp({ jsonrpc: "2.0", id: ++seq, method, params });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      result?: { structuredContent?: Record<string, unknown>; isError?: boolean } & Record<
        string,
        unknown
      >;
      error?: { code: number; message: string };
    };
  };
  const tool = async (name: string, args: unknown = {}) =>
    (await rpc("tools/call", { name, arguments: args })).result;
  const settings = (body: unknown) => call(`${base}/settings/actions`, { method: "POST", body });
  const tokenRow = async () =>
    (
      await getSystemDb()
        .select()
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.hash, createHash("sha256").update(token).digest("hex")))
    )[0];

  it("creates a metrics:read token, shown once and stored as a hash", async (ctx) => {
    if (!reachable) return ctx.skip();
    expect(
      (
        await settings({
          action: "create_token",
          tokenName: "Release checker",
          tokenScope: "runs:write",
          tokenExpiryDays: 90,
        })
      ).status,
    ).toBe(400);
    const res = await settings({
      action: "create_token",
      tokenName: "Release checker",
      tokenScope: "metrics:read",
      tokenExpiryDays: 90,
    });
    expect(res.status).toBe(200);
    token = ((await res.json()) as { token: string }).token;
    expect(token).toMatch(/^sfp_[A-Za-z0-9_-]{43}$/);
    const row = await tokenRow();
    expect(row).toEqual(
      expect.objectContaining({
        name: "Release checker",
        scope: "metrics:read",
        prefix: `${token.slice(0, 10)}…`,
        projectId: ids.project,
        lastUsedAt: null,
      }),
    );
    expect(JSON.stringify(row)).not.toContain(token);
    const tab = (await (await call(`${base}/settings/tokens`)).json()) as {
      tokens: { name: string; prefix: string }[];
    };
    expect(JSON.stringify(tab)).not.toContain(token);
    expect(tab.tokens.find((t) => t.name === "Release checker")?.prefix).toBe(row?.prefix);
  });

  it("speaks MCP and answers with the health the Metrics page shows", async (ctx) => {
    if (!reachable) return ctx.skip();
    const init = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.result).toEqual(
      expect.objectContaining({
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        instructions: expect.stringContaining("old_data"),
      }),
    );
    expect((await mcp({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const listed = (await rpc("tools/list")).result as { tools: { name: string }[] };
    expect(listed.tools.map((t) => t.name)).toEqual(["list_metrics", "read_metric", "metric_sql"]);

    const page = (await (await call(`${base}/metrics?env=prod`)).json()) as MetricList;
    const listMetrics = (await tool("list_metrics"))?.structuredContent as {
      environment: { slug: string };
      metrics: { name: string; health: Record<string, unknown>; url: string }[];
    };
    expect(listMetrics.environment.slug).toBe("prod");
    expect(listMetrics.metrics.map((m) => [m.name, m.health.state])).toEqual(
      page.metrics.map((m) => [m.name, m.health.state]),
    );
    const gross = listMetrics.metrics.find((m) => m.name === "gross_sales");
    const pageGross = page.metrics.find((m) => m.name === "gross_sales");
    expect(gross?.health).toEqual({ ...pageGross?.health, guidance: expect.any(String) });
    expect(gross?.url).toMatch(/\/w\/metrics-test\/p\/shop\/metrics\?env=prod&metric=gross_sales$/);

    const read = (await tool("read_metric", { name: "new_customers" }))?.structuredContent as {
      definition: { formula: string; owner: string };
      health: { state: string; guidance: string };
      lineage: unknown[];
    };
    const detail = (await (await call(`${base}/metrics/new_customers`)).json()) as MetricDetail;
    expect(read.definition).toEqual(
      expect.objectContaining({ formula: "count(distinct customer_id)", owner: "Growth" }),
    );
    expect(read.health.state).toBe(detail.health.state);
    expect(read.lineage).toEqual(detail.lineage);
    if (detail.health.state === "old_data")
      expect(read.health.guidance).toMatch(/^Do not present this as current/);

    const staging = (await tool("list_metrics", { environment: "staging" }))?.structuredContent as {
      environment: { slug: string };
    };
    expect(staging.environment.slug).toBe("staging");

    // Mistakes are answers the agent can read, not protocol failures.
    const noEnv = await tool("list_metrics", { environment: "qa" });
    expect(noEnv?.isError).toBe(true);
    expect(JSON.stringify(noEnv?.structuredContent)).toContain("prod, staging");
    const noMetric = await tool("read_metric", { name: "nope" });
    expect(noMetric?.isError).toBe(true);
    expect((await rpc("tools/call", { name: "read_metric", arguments: {} })).error?.code).toBe(
      -32602,
    );
    expect((await rpc("resources/list")).error?.code).toBe(-32601);

    // Every question is in the audit log under the token's name, and the token was seen.
    const audit = await getSystemDb()
      .select({ text: schema.auditEvents.text, source: schema.auditEvents.source })
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.workspaceId, ids.workspace),
          eq(schema.auditEvents.actorLabel, "API token Release checker"),
        ),
      );
    expect(audit.map((a) => a.text)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^list_metrics in Production: \d+ metrics, \d+ not healthy$/),
        `read_metric new_customers in Production: ${detail.health.state}`,
        "read_metric nope in Production: no such metric",
        expect.stringMatching(/^list_metrics: No environment "qa"\./),
        expect.stringMatching(/^read_metric: invalid arguments \(name /),
      ]),
    );
    expect(new Set(audit.map((a) => a.source))).toEqual(new Set(["MCP"]));
    expect((await tokenRow())?.lastUsedAt).toBeInstanceOf(Date);
  });

  it("lists agents and what they were told, and keeps a revoked agent's questions", async (ctx) => {
    if (!reachable) return ctx.skip();
    type Q = {
      agentId: string | null;
      agentName: string;
      tool: string;
      metric: string | null;
      outcome: string;
      warned: boolean;
      detail: string | null;
      environment: string | null;
    };
    type Agent = {
      id: string;
      name: string;
      client: string | null;
      createdBy: string | null;
      lastQuestionAt: string | null;
      questions: number;
      warned: number;
    };
    const page = async () =>
      (await (await call(`${base}/agents`)).json()) as { agents: Agent[]; recent: Q[] };

    const first = await page();
    const release = first.agents.find((a) => a.name === "Release checker");
    const asked = first.recent.filter((q) => q.agentName === "Release checker");
    expect(release).toEqual(
      expect.objectContaining({
        client: null,
        createdBy: expect.any(String),
        lastQuestionAt: expect.any(String),
      }),
    );
    // Every tool call the previous test made is a question, failures included.
    expect(release?.questions).toBe(asked.length);
    expect(release?.warned).toBe(asked.filter((q) => q.warned).length);
    expect(asked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: "list_metrics",
          outcome: "listed",
          environment: "Production",
          detail: expect.stringMatching(/^\d+ metrics, \d+ not healthy$/),
        }),
        expect.objectContaining({
          tool: "read_metric",
          metric: "nope",
          outcome: "no_metric",
          warned: false,
        }),
        expect.objectContaining({
          tool: "list_metrics",
          outcome: "error",
          detail: expect.stringContaining('No environment "qa"'),
        }),
        expect.objectContaining({
          tool: "read_metric",
          outcome: "error",
          detail: expect.stringMatching(/^Invalid arguments/),
        }),
      ]),
    );

    // One agent: the metrics it read, with their health now, the same as the Metrics page.
    const detail = (await (await call(`${base}/agents/${release?.id}`)).json()) as {
      metrics: { name: string; asked: number; environmentSlug: string; health: string | null }[];
      questions: Q[];
    };
    const now = (await (await call(`${base}/metrics/new_customers?env=prod`)).json()) as {
      health: { state: string };
    };
    expect(detail.metrics.find((m) => m.name === "new_customers")).toEqual(
      expect.objectContaining({ environmentSlug: "prod", health: now.health.state }),
    );
    expect(detail.metrics.find((m) => m.name === "nope")).toBeUndefined();
    expect(detail.questions).toHaveLength(asked.length);
    expect((await call(`${base}/agents/not-a-token`)).status).toBe(404);
    expect((await call(`${base}/agents/${"-".repeat(36)}`)).status).toBe(404);

    // Connected from the Agents page: its client and who connected it are kept.
    const created = (await (
      await settings({
        action: "create_token",
        tokenName: "Cursor notebook",
        tokenScope: "metrics:read",
        tokenExpiryDays: 30,
        tokenClient: "cursor",
      })
    ).json()) as { token: string; tokenId: string };
    const waiting = (await page()).agents.find((a) => a.id === created.tokenId);
    expect(waiting).toEqual(
      expect.objectContaining({ client: "cursor", lastQuestionAt: null, questions: 0 }),
    );
    await mcp(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "read_metric", arguments: { name: "gross_sales" } },
      },
      {},
      created.token,
    );
    expect((await page()).agents.find((a) => a.id === created.tokenId)?.questions).toBe(1);
    // Revoked: gone from the agents, its question stays with its name.
    await settings({ action: "revoke_token", tokenId: created.tokenId });
    const after = await page();
    expect(after.agents.find((a) => a.id === created.tokenId)).toBeUndefined();
    expect(after.recent[0]).toEqual(
      expect.objectContaining({
        agentId: null,
        agentName: "Cursor notebook",
        metric: "gross_sales",
      }),
    );

    // The audit log reads the rows tokens and agents write (TOKEN, AGENT).
    const audit = await call(`/api/workspaces/${WS}/audit`);
    expect(audit.status).toBe(200);
    const tags = ((await audit.json()) as { events: { tag: string }[] }).events.map((e) => e.tag);
    expect(tags).toEqual(expect.arrayContaining(["TOKEN", "AGENT"]));
  });

  it("holds back what the project's rule says, and records it", async (ctx) => {
    if (!reachable) return ctx.skip();
    type Page = { rule: Record<string, string>; recent: { held: boolean; outcome: string }[] };
    const agentsPage = async () => (await (await call(`${base}/agents`)).json()) as Page;
    expect((await agentsPage()).rule).toEqual({
      test_warning: "warn",
      failed_test: "warn",
      old_data: "warn",
      broken: "hold",
    });

    // Staging has never built: every metric there is Broken, so by default it is held back.
    const held = (await tool("read_metric", { name: "new_customers", environment: "staging" }))
      ?.structuredContent as Record<string, unknown> & {
      health: { state: string; guidance: string };
    };
    expect(held).toEqual(
      expect.objectContaining({ name: "new_customers", heldBack: true, url: expect.any(String) }),
    );
    expect(held.health.state).toBe("broken");
    expect(held.health.guidance).toMatch(/^starfield is holding new_customers back: /);
    expect(held).not.toHaveProperty("definition");
    expect(held).not.toHaveProperty("lineage");
    const list = (await tool("list_metrics", { environment: "staging" }))?.structuredContent as {
      metrics: Record<string, unknown>[];
    };
    expect(list.metrics.every((m) => m.heldBack === true && !("builtOn" in m))).toBe(true);
    expect((await agentsPage()).recent[0]).toEqual(
      expect.objectContaining({ held: false, outcome: "listed" }),
    );
    expect((await agentsPage()).recent[1]).toEqual(
      expect.objectContaining({ held: true, outcome: "broken" }),
    );

    // An admin holds Old data back too: the change is audited and applies to the next question.
    const set = (rule: Record<string, string>) =>
      settings({ action: "set_agent_rule", agentRule: rule });
    expect(
      (await set({ test_warning: "warn", failed_test: "warn", old_data: "hold", broken: "hold" }))
        .status,
    ).toBe(200);
    const [changed] = await getSystemDb()
      .select({ text: schema.auditEvents.text, tag: schema.auditEvents.tag })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.workspaceId, ids.workspace))
      .orderBy(desc(schema.auditEvents.createdAt))
      .limit(1);
    expect(changed).toEqual({ tag: "AGENT", text: "Changed what agents get: Old data held back" });
    const old = (await tool("read_metric", { name: "new_customers" }))?.structuredContent as {
      heldBack?: boolean;
      health: { state: string };
    };
    expect(old).toEqual(expect.objectContaining({ heldBack: true }));
    expect(old.health.state).toBe("old_data");

    // The Metrics page counts agents' questions per metric and marks what is held back.
    const page = (await (await call(`${base}/metrics?env=prod`)).json()) as MetricList;
    expect(page.agentRule?.old_data).toBe("hold");
    expect(page.agents?.new_customers?.agents).toBe(1);
    expect(page.agents?.nope).toBeUndefined();
    const panel = (await (
      await call(`${base}/metrics/new_customers?env=prod`)
    ).json()) as MetricDetail;
    expect(panel.agents).toEqual(
      expect.objectContaining({
        heldBack: true,
        byAgent: [
          expect.objectContaining({ name: "Release checker", state: "old_data", held: true }),
        ],
      }),
    );

    // A second agent with the same name is still a second agent, on the page and in the panel.
    const twin = await settings({
      action: "create_token",
      tokenName: "Release checker",
      tokenScope: "metrics:read",
      tokenExpiryDays: 30,
    });
    const twinToken = ((await twin.json()) as { token: string }).token;
    const twinCall = { name: "read_metric", arguments: { name: "new_customers" } };
    for (const id of [1, 2])
      expect(
        (await mcp({ jsonrpc: "2.0", id, method: "tools/call", params: twinCall }, {}, twinToken))
          .status,
      ).toBe(200);
    const again = (await (await call(`${base}/metrics?env=prod`)).json()) as MetricList;
    expect(again.agents?.new_customers).toEqual({
      questions: (page.agents?.new_customers?.questions ?? 0) + 2,
      agents: 2,
    });
    const both = (await (
      await call(`${base}/metrics/new_customers?env=prod`)
    ).json()) as MetricDetail;
    expect(both.agents?.byAgent.map((a) => [a.name, a.asked])).toEqual([
      ["Release checker", 2],
      ["Release checker", panel.agents?.byAgent[0]?.asked],
    ]);
    expect(both.agents?.questions).toBe((panel.agents?.questions ?? 0) + 2);

    expect((await set({ ...DEFAULT_AGENT_RULE, broken: "nope" })).status).toBe(400);
    expect((await set(DEFAULT_AGENT_RULE)).status).toBe(200);
  });

  it("compiles a metric to SQL with the health of every table it reads", async (ctx) => {
    if (!reachable) return ctx.skip();
    // Needs `uv sync` in metric-compiler; CI installs it, so there a missing compiler is a failure.
    if (!metricCompilerInstalled() && !process.env.CI) return ctx.skip();
    const db = getSystemDb();
    const ask = async (args: Record<string, unknown>) => tool("metric_sql", args);
    const sqlOf = async (args: Record<string, unknown>) => {
      const a = await ask(args);
      expect(a?.isError, JSON.stringify(a?.structuredContent)).toBe(false);
      return a?.structuredContent as unknown as MetricSql;
    };
    const errorOf = async (args: Record<string, unknown>) => {
      const a = await ask(args);
      expect(a?.isError).toBe(true);
      return String(a?.structuredContent?.error);
    };
    const questions = (limit: number) =>
      db
        .select()
        .from(schema.agentQuestions)
        .where(eq(schema.agentQuestions.workspaceId, ids.workspace))
        .orderBy(desc(schema.agentQuestions.createdAt), schema.agentQuestions.metric)
        .limit(limit);

    // No run stored a semantic manifest; then one does, but it is still going.
    expect(await errorOf({ metrics: ["gross_sales"] })).toMatch(/^No finished run in Production/);
    const defines = await heldRun(90);
    // As in run 2: orders is built and fails a test, and customers is skipped.
    const results = await defines(
      "/results",
      JSON.stringify({
        step: 1,
        nodes: [
          ...MODELS.filter((m) => m !== "customers").map((m) => result("model", m, "success")),
          result("test", "not_null_orders_amount", "fail", 214),
          result("model", "customers", "skipped"),
        ],
      }),
    );
    expect(results.status).toBe(200);
    /** The project's manifest, with its tables in another schema than the fixture's. */
    const manifestIn = (where: string) =>
      fixture.replace(/\\"acme\\"\.\\"main\\"\.\\"(\w+)\\"/g, `${where}.$1`);
    expect((await defines("/artifacts/manifest.json", manifestIn("analytics.marts"))).status).toBe(
      200,
    );
    const stored = await defines(
      "/artifacts/semantic_manifest.json",
      readFileSync(
        resolve(__dirname, "../../metric-compiler/tests/semantic_manifest.json"),
        "utf8",
      ),
    );
    expect(stored.status).toBe(200);
    expect(await errorOf({ metrics: ["gross_sales"] })).toMatch(/^No finished run in Production/);
    await db
      .update(schema.runs)
      .set({ status: "succeeded" })
      .where(and(eq(schema.runs.projectId, ids.project), eq(schema.runs.number, 90)));

    const monthly = await sqlOf({ metrics: ["gross_sales"], grain: "month", start: "2026-01-10" });
    expect(monthly.sql).toContain("FROM analytics.marts.orders");
    expect(monthly.warehouse).toBe("Postgres");
    expect(monthly.definedIn?.number).toBe(90);
    expect(monthly.dimensions).toEqual(["metric_time__month"]);
    expect(monthly.dates).toEqual({ start: "2026-01-01", end: null });
    expect(monthly.instructions).toContain("not the dates you asked for");
    expect(monthly.metrics[0]?.health.state).toBe("failed_test");
    expect(monthly.unchecked).toEqual([]);
    const [logged] = await questions(1);
    expect(logged).toEqual(
      expect.objectContaining({
        tool: "metric_sql",
        metric: "gross_sales",
        outcome: "failed_test",
        warned: true,
        sql: monthly.sql,
      }),
    );

    // Split by a customer's dimension, the same metric also reads customers, which is out of date.
    const joined = await sqlOf({
      metrics: ["gross_sales"],
      dimensions: ["customer__first_order__month"],
    });
    expect(joined.sql).toContain("analytics.marts.customers");
    expect(joined.metrics[0]?.health).toEqual(
      expect.objectContaining({
        state: "old_data",
        // Why customers was skipped: the test on the model it reads.
        reason: "not_null_orders_amount failed on 214 rows.",
        trueUpTo: expect.objectContaining({ number: expect.any(Number) }),
      }),
    );
    expect(joined.metrics[0]?.health.guidance).toMatch(/^Do not present this as current/);

    // Two metrics: one statement, each with its own health, one audit line and two questions.
    const two = await sqlOf({ metrics: ["gross_sales", "new_customers"], grain: "month" });
    expect(two.metrics.map((m) => [m.name, m.health.state])).toEqual([
      ["gross_sales", "failed_test"],
      ["new_customers", "old_data"],
    ]);
    expect((await questions(2)).map((q) => [q.metric, q.outcome])).toEqual([
      ["gross_sales", "failed_test"],
      ["new_customers", "old_data"],
    ]);
    const [line] = await db
      .select({ text: schema.auditEvents.text })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.workspaceId, ids.workspace))
      .orderBy(desc(schema.auditEvents.createdAt))
      .limit(1);
    expect(line?.text).toBe(
      "metric_sql gross_sales, new_customers in Production: failed_test; old_data",
    );

    // Which model a table is comes from the same run as the SQL. A later run that is still going
    // has moved customers to another schema: the answer stays what it was. Once it has renamed the
    // model, what the old one was built from is gone, so there is no SQL that reads it.
    const byCustomer = { metrics: ["gross_sales"], dimensions: ["customer__first_order__month"] };
    const going = await heldRun(91);
    const moved = await going("/artifacts/manifest.json", manifestIn("analytics.gold"));
    expect(moved.status).toBe(200);
    const during = await sqlOf(byCustomer);
    expect(during.sql).toBe(joined.sql);
    expect(during.metrics[0]?.health).toEqual(joined.metrics[0]?.health);
    expect(during.unchecked).toEqual([]);
    const rename = (from: string, to: string) =>
      db
        .update(schema.models)
        .set({ name: to, uniqueId: `model.acme_analytics.${to}` })
        .where(and(eq(schema.models.projectId, ids.project), eq(schema.models.name, from)));
    await rename("customers", "dim_customers");
    expect(await errorOf(byCustomer)).toContain(
      "The project no longer has customers, which run #90",
    );
    expect((await sqlOf({ metrics: ["gross_sales"] })).sql).toContain("analytics.marts.orders");
    await rename("dim_customers", "customers");

    // A table the run's manifest does not know is named, and with no table list there is no SQL.
    const ofRun = and(
      eq(schema.artifacts.workspaceId, ids.workspace),
      eq(schema.artifacts.name, "manifest.json"),
      inArray(
        schema.artifacts.runId,
        db
          .select({ id: schema.runs.id })
          .from(schema.runs)
          .where(and(eq(schema.runs.projectId, ids.project), eq(schema.runs.number, 90))),
      ),
    );
    const [listed] = await db
      .select({ tables: schema.artifacts.tables })
      .from(schema.artifacts)
      .where(ofRun);
    expect(listed?.tables).toEqual({
      "analytics.marts.customers": "model.acme_analytics.customers",
      "analytics.marts.orders": "model.acme_analytics.orders",
    });
    const setTables = (tables: Record<string, string> | null) =>
      db.update(schema.artifacts).set({ tables }).where(ofRun);
    await setTables({ "analytics.marts.orders": "model.acme_analytics.orders" });
    const unknown = await sqlOf(byCustomer);
    expect(unknown.unchecked).toEqual(["analytics.marts.customers"]);
    expect(unknown.instructions).toContain("no build of analytics.marts.customers on record");
    await setTables(null);
    expect(await errorOf(byCustomer)).toContain("could not read the manifest of run #90");
    await setTables(listed?.tables ?? null);

    // Held back: by its own state, and by that of a table it joins.
    const broken = await sqlOf({ metrics: ["gross_sales"], environment: "staging" });
    expect(broken).toEqual(expect.objectContaining({ sql: null, definedIn: null }));
    expect(broken.metrics[0]?.heldBack).toBe(true);
    const set = (agentRule: Record<string, string>) =>
      settings({ action: "set_agent_rule", agentRule });
    expect((await set({ ...DEFAULT_AGENT_RULE, old_data: "hold" })).status).toBe(200);
    const heldJoin = await sqlOf({
      metrics: ["gross_sales"],
      dimensions: ["customer__first_order__month"],
    });
    expect(heldJoin.sql).toBeNull();
    expect(JSON.stringify(heldJoin)).not.toContain("SELECT");
    expect((await questions(1))[0]).toEqual(
      expect.objectContaining({ held: true, outcome: "old_data", sql: null }),
    );
    expect((await sqlOf({ metrics: ["gross_sales"] })).sql).toContain("SELECT");
    expect((await set(DEFAULT_AGENT_RULE)).status).toBe(200);

    // What cannot be compiled says what to change. A misspelt argument is refused, not ignored.
    expect(await errorOf({ metrics: ["gross_sales"], dimensions: ["region"] })).toContain(
      "order__status",
    );
    expect(await errorOf({ metrics: ["revenue"] })).toContain('No metric named "revenue"');
    const misspelt = await rpc("tools/call", {
      name: "metric_sql",
      arguments: { metrics: ["gross_sales"], filter: "status = 'x'" },
    });
    expect(misspelt.error).toEqual(
      expect.objectContaining({ code: -32602, message: expect.stringContaining("filter") }),
    );
    const contributes = (value: boolean) =>
      db
        .update(schema.environments)
        .set({ contributesToLineage: value })
        .where(eq(schema.environments.id, ids.prod));
    await contributes(false);
    expect(await errorOf({ metrics: ["gross_sales"] })).toContain("builds branches");
    await contributes(true);

    // The compiler is replaced when it is gone.
    await stopMetricCompiler();
    expect((await sqlOf({ metrics: ["gross_sales"] })).sql).toContain("SUM(amount)");

    expect(compiledInside.length).toBeGreaterThan(5);
    expect(new Set(compiledInside)).toEqual(new Set([null]));

    // The same over plain HTTP, logged as such.
    const post = (body: unknown, bearer = token) =>
      app.request("/api/metrics/sql", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      });
    const http = await post({ metrics: ["gross_sales"] });
    expect(http.status).toBe(200);
    expect(await http.json()).toEqual(await sqlOf({ metrics: ["gross_sales"] }));
    expect((await post({ metrics: ["gross_sales"] }, "sfp_nope")).status).toBe(401);
    expect((await post({ metrics: ["revenue"] })).status).toBe(422);
    expect((await post({ metrics: [] })).status).toBe(400);
    const sources = await db
      .select({ source: schema.auditEvents.source, text: schema.auditEvents.text })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.workspaceId, ids.workspace))
      .orderBy(desc(schema.auditEvents.createdAt))
      .limit(2);
    expect(sources.map((e) => e.source)).toEqual(["API", "API"]);
  });

  it("shows a person a metric's SQL on its panel, whatever its health", async (ctx) => {
    if (!reachable) return ctx.skip();
    if (!metricCompilerInstalled() && !process.env.CI) return ctx.skip();
    const db = getSystemDb();
    const asked = async () =>
      (
        await db
          .select({ id: schema.agentQuestions.id })
          .from(schema.agentQuestions)
          .where(eq(schema.agentQuestions.workspaceId, ids.workspace))
      ).length;
    const before = await asked();
    const compiles = compiledInside.length;
    const path = (metric: string, query = "") => `${base}/metrics/${metric}/sql${query}`;
    const panel = async (metric: string, query = "") => {
      const res = await call(path(metric, query));
      expect(res.status).toBe(200);
      return (await res.json()) as MetricPanelSql;
    };

    // By month and in production unless asked otherwise, from the run the agents' SQL comes from.
    const monthly = await panel("gross_sales");
    expect(monthly).toEqual(
      expect.objectContaining({
        missing: null,
        warehouse: "Postgres",
        definedIn: expect.objectContaining({ number: 90 }),
        alsoReads: [],
        unchecked: [],
        heldBack: null,
      }),
    );
    expect(monthly.sql).toContain("DATE_TRUNC('month', order_date)");
    // The metric's own date is not offered: "one row per" already splits by it.
    expect(monthly.splits).toEqual([
      { name: "customer__first_order", label: "first_order", model: "customers", time: true },
      { name: "order__status", label: "status", model: "orders", time: false },
    ]);
    expect((await panel("gross_sales", "?grain=total")).sql).not.toContain("DATE_TRUNC");
    expect((await panel("gross_sales", "?grain=year&split=order__status")).sql).toMatch(
      /DATE_TRUNC\('year', order_date\)[\s\S]*status AS order__status/,
    );

    // A time column follows the period, by month for a total. Its table is out of date: said so.
    const joined = await panel("gross_sales", "?grain=year&split=customer__first_order");
    expect(joined.sql).toContain("customer__first_order__year");
    expect(joined.alsoReads).toEqual([
      { model: "customers", health: expect.objectContaining({ state: "old_data" }) },
    ]);
    expect((await panel("gross_sales", "?grain=total&split=customer__first_order")).sql).toContain(
      "customer__first_order__month",
    );

    // Held back from agents, by its own state or a joined table's: a person still gets it.
    const set = (agentRule: Record<string, string>) =>
      settings({ action: "set_agent_rule", agentRule });
    expect((await set({ ...DEFAULT_AGENT_RULE, old_data: "hold" })).status).toBe(200);
    const own = await panel("new_customers");
    expect(own.sql).toContain("SELECT");
    expect(own.heldBack).toEqual({ state: "old_data", model: null });
    const byJoin = await panel("gross_sales", "?split=customer__first_order");
    expect(byJoin.heldBack).toEqual({ state: "old_data", model: "customers" });
    expect((await panel("gross_sales")).heldBack).toBeNull();
    expect((await set(DEFAULT_AGENT_RULE)).status).toBe(200);

    // Why there is none.
    const missing = async (metric: string, query = "") => {
      const a = await panel(metric, query);
      expect(a.sql).toBeNull();
      return a.missing;
    };
    // Staging builds branches here. Were it to build the project's own models, it has no run yet.
    expect(await missing("gross_sales", "?env=staging")).toEqual(
      expect.objectContaining({ reason: "branches", elsewhere: ["Production"] }),
    );
    const stagingContributes = (value: boolean) =>
      db
        .update(schema.environments)
        .set({ contributesToLineage: value })
        .where(
          and(
            eq(schema.environments.projectId, ids.project),
            eq(schema.environments.slug, "staging"),
          ),
        );
    await stagingContributes(true);
    expect((await missing("gross_sales", "?env=staging"))?.reason).toBe("no_build");
    await stagingContributes(false);
    expect(await missing("gross_sales", "?split=region")).toEqual({
      reason: "refused",
      detail: expect.stringContaining("order__status"),
      elsewhere: [],
    });
    compilerDown = true;
    try {
      expect((await missing("gross_sales"))?.reason).toBe("unavailable");
    } finally {
      compilerDown = false;
    }
    expect((await call(path("revenue"))).status).toBe(404);
    expect((await call(path("gross_sales", "?env=nope"))).status).toBe(404);
    expect((await call(path("gross_sales", "?grain=hour"))).status).toBe(400);

    // Only for members with access to the project, though it opens its own transactions.
    expect((await app.request(path("gross_sales"))).status).toBe(401);
    const other = "metrics+outsider@acme.com";
    await db.insert(schema.users).values({ email: other, name: "Outsider" }).onConflictDoNothing();
    const login = await app.request("/api/auth/dev-login", {
      method: "POST",
      body: JSON.stringify({ email: other }),
      headers: { "content-type": "application/json" },
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] as string;
    const as = () => app.request(path("gross_sales"), { headers: { cookie } });
    expect((await as()).status).toBe(403);
    const [user] = await db.select().from(schema.users).where(eq(schema.users.email, other));
    await db
      .insert(schema.memberships)
      .values({ workspaceId: ids.workspace, userId: user?.id as string, role: "member" });
    expect((await as()).status).toBe(403);

    // No transaction is open while it compiles, and a person's look is no agent's question.
    expect(compiledInside.length).toBeGreaterThan(compiles);
    expect(new Set(compiledInside)).toEqual(new Set([null]));
    expect(await asked()).toBe(before);
  });

  it("gives a token with models:read and runs:read the model and run tools", async (ctx) => {
    if (!reachable) return ctx.skip();
    expect(
      (
        await settings({
          action: "create_token",
          tokenName: "Investigator",
          tokenScope: "metrics:write",
          tokenExpiryDays: 30,
        })
      ).status,
    ).toBe(400);
    // Asked out of order and without metrics:read: stored in order, with metrics:read added.
    const res = await settings({
      action: "create_token",
      tokenName: "Investigator",
      tokenScope: "runs:read models:read",
      tokenExpiryDays: 30,
    });
    expect(res.status).toBe(200);
    const wide = ((await res.json()) as { token: string }).token;
    const [row] = await getSystemDb()
      .select({ scope: schema.apiTokens.scope })
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.hash, createHash("sha256").update(wide).digest("hex")));
    expect(row?.scope).toBe("metrics:read models:read runs:read");

    let id = 1000;
    const rpcAs = async (bearer: string, method: string, params?: unknown) =>
      (await (await mcp({ jsonrpc: "2.0", id: ++id, method, params }, {}, bearer)).json()) as {
        result: Record<string, unknown> & {
          structuredContent: Record<string, unknown>;
          isError: boolean;
        };
      };
    const use = async (name: string, args: Record<string, unknown> = {}, bearer = wide) =>
      (await rpcAs(bearer, "tools/call", { name, arguments: args })).result;

    const tools = (await rpcAs(wide, "tools/list")).result as unknown as {
      tools: { name: string }[];
    };
    expect(tools.tools.map((t) => t.name)).toEqual([
      "list_metrics",
      "read_metric",
      "metric_sql",
      "search_models",
      "read_model",
      "lineage",
      "run_status",
      "failing_tests",
    ]);
    const init = (await rpcAs(wide, "initialize", { protocolVersion: "2025-06-18" })).result;
    expect(init.instructions).toMatch(/follow its model upstream with lineage/);

    // The metrics-only token sees three tools, and is told why it cannot call the others.
    const narrow = (await rpcAs(token, "tools/list")).result as unknown as {
      tools: { name: string }[];
    };
    expect(narrow.tools).toHaveLength(3);
    const refused = await use("search_models", {}, token);
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.structuredContent)).toContain("models:read");

    const search = (await use("search_models", { query: "orders" })).structuredContent as {
      models: { name: string; lastBuild: string; url: string }[];
    };
    expect(search.models[0]?.name).toBe("orders");
    expect(search.models.map((m) => m.name)).toContain("stg_orders");
    expect(search.models[0]?.url).toMatch(/\/w\/metrics-test\/p\/shop\/models\/orders\?env=prod$/);

    const model = (await use("read_model", { name: "orders" })).structuredContent as {
      name: string;
      columns: unknown[];
      builtFrom: { name: string }[];
      builtOn: { name: string }[];
      metrics: { name: string; state: string }[];
      lastBuild: { summary: string };
    };
    expect(model.name).toBe("orders");
    expect(Array.isArray(model.columns)).toBe(true);
    expect(model.builtFrom.map((n) => n.name)).toContain("stg_orders");
    expect(model.builtOn.map((n) => n.name)).toContain("customers");
    expect(model.metrics.map((m) => m.name)).toContain("gross_sales");
    expect(model.lastBuild.summary).toMatch(/^Built /);

    const lineage = (await use("lineage", { name: "customers", direction: "upstream" }))
      .structuredContent as { nodes: { name: string; direction: string; distance: number }[] };
    expect(lineage.nodes[0]).toEqual(expect.objectContaining({ name: "customers", distance: 0 }));
    expect(lineage.nodes.find((n) => n.name === "orders")).toEqual(
      expect.objectContaining({ direction: "upstream", distance: 1 }),
    );
    expect(lineage.nodes.find((n) => n.name === "stg_orders")?.distance).toBe(2);
    expect(lineage.nodes.some((n) => n.direction === "downstream")).toBe(false);

    const run = (await use("run_status", { run: 2 })).structuredContent as {
      run: { number: number; status: string; problems: { name: string; status: string }[] };
    };
    expect(run.run.number).toBe(2);
    expect(run.run.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "not_null_orders_amount", status: "fail" }),
        expect.objectContaining({ name: "customers", status: "skipped" }),
      ]),
    );
    const latest = (await use("run_status")).structuredContent as {
      recent: { number: number }[];
      run: { number: number };
    };
    expect(latest.run.number).toBeGreaterThanOrEqual(2);
    expect(latest.recent.length).toBeGreaterThan(0);

    // Test results come from each environment's own runs: a staging failure stays in staging.
    const db = getSystemDb();
    const [staging] = await db
      .select({ id: schema.environments.id })
      .from(schema.environments)
      .where(
        and(
          eq(schema.environments.projectId, ids.project),
          eq(schema.environments.slug, "staging"),
        ),
      );
    const [stagingRun] = await db
      .insert(schema.runs)
      .values({
        workspaceId: ids.workspace,
        projectId: ids.project,
        number: 9001,
        jobName: "Staging build",
        environmentId: staging?.id as string,
        status: "failed",
        trigger: "manual",
        commands: ["dbt build"],
        startedAt: new Date(),
        finishedAt: new Date(),
      })
      .returning({ id: schema.runs.id });
    await db.insert(schema.runResults).values([
      {
        workspaceId: ids.workspace,
        runId: stagingRun?.id as string,
        step: 1,
        uniqueId: "test.shop.stg_payments",
        type: "test",
        name: "stg_payments",
        status: "fail",
        failures: 7,
      },
      {
        workspaceId: ids.workspace,
        runId: stagingRun?.id as string,
        step: 1,
        uniqueId: "test.shop.branch_only_check",
        type: "test",
        name: "branch_only_check",
        status: "fail",
        failures: 1,
      },
    ]);
    // A later build skips the test because its model failed: the failure still stands.
    const [skippedRun] = await db
      .insert(schema.runs)
      .values({
        workspaceId: ids.workspace,
        projectId: ids.project,
        number: 9002,
        jobName: "Staging build",
        environmentId: staging?.id as string,
        status: "failed",
        trigger: "manual",
        commands: ["dbt build"],
        startedAt: new Date(),
        finishedAt: new Date(),
      })
      .returning({ id: schema.runs.id });
    await db.insert(schema.runResults).values({
      workspaceId: ids.workspace,
      runId: skippedRun?.id as string,
      step: 1,
      uniqueId: "test.shop.stg_payments",
      type: "test",
      name: "stg_payments",
      status: "skipped",
    });
    type Failing = {
      environment: { slug: string };
      tests: {
        name: string;
        status: string;
        run: number;
        model: string | null;
        metrics: { name: string; through?: string[] }[];
      }[];
    };
    const prodTests = (await use("failing_tests")).structuredContent as Failing;
    expect(prodTests.environment.slug).toBe("prod");
    expect(prodTests.tests.some((t) => t.run === 9001)).toBe(false);
    const stagingTests = (await use("failing_tests", { environment: "staging" }))
      .structuredContent as Failing;
    const leaked = stagingTests.tests.find((t) => t.name === "stg_payments");
    expect(leaked).toEqual(expect.objectContaining({ status: "fail", run: 9001 }));
    // A test only this environment has is listed, and says it has no model on record.
    expect(stagingTests.tests.find((t) => t.name === "branch_only_check")).toEqual(
      expect.objectContaining({ model: null, note: expect.stringMatching(/lineage/), metrics: [] }),
    );
    // stg_payments feeds orders, so the metrics on orders are affected too.
    expect(leaked?.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "gross_sales", through: ["orders"] }),
      ]),
    );
    // A run asked for by number is recorded in the environment it ran in.
    expect((await use("run_status", { run: 9001 })).isError).toBe(false);
    const asked = (await (await call(`${base}/agents`)).json()) as {
      recent: { tool: string; environmentSlug: string | null }[];
    };
    expect(asked.recent[0]).toEqual(
      expect.objectContaining({ tool: "run_status", environmentSlug: "staging" }),
    );

    // A model that does not exist is an answer, recorded as not found with what was asked.
    const missing = await use("read_model", { name: "nope" });
    expect(missing.isError).toBe(true);
    expect((await use("run_status", { run: 99_999 })).isError).toBe(true);
    const agents = (await (await call(`${base}/agents`)).json()) as {
      agents: { name: string; scopes: string[] }[];
      recent: { tool: string; subject: string | null; outcome: string }[];
    };
    expect(agents.agents.find((a) => a.name === "Investigator")?.scopes).toEqual([
      "metrics:read",
      "models:read",
      "runs:read",
    ]);
    expect(agents.recent[1]).toEqual(
      expect.objectContaining({ tool: "read_model", subject: "nope", outcome: "not_found" }),
    );
    expect(agents.recent.find((q) => q.tool === "lineage")?.subject).toBe("customers");
  });

  it("limits how many calls each token makes in a minute", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    const create = async (tokenName: string) => {
      const res = await settings({
        action: "create_token",
        tokenName,
        tokenScope: "metrics:read",
        tokenExpiryDays: 30,
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { token: string }).token;
    };
    const setLimit = (overrides: { agentCallsPerMinute: number } | null) =>
      db
        .update(schema.workspaces)
        .set({ overrides })
        .where(eq(schema.workspaces.id, ids.workspace));
    const row = and(
      eq(schema.apiTokens.workspaceId, ids.workspace),
      eq(schema.apiTokens.name, "Looper"),
    );
    const [looper, other] = [await create("Looper"), await create("Bystander")];
    const list = async (bearer: string) => {
      const params = { name: "list_metrics", arguments: {} };
      const res = await mcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params }, {}, bearer);
      // Never an HTTP error: the client would show it as a broken server, not to the model.
      expect(res.status).toBe(200);
      return (
        (await res.json()) as {
          result: {
            isError: boolean;
            structuredContent: { error?: string; retryAfterSeconds?: number };
          };
        }
      ).result;
    };
    const refusals = async () =>
      (
        await db
          .select({ detail: schema.agentQuestions.detail, tool: schema.agentQuestions.tool })
          .from(schema.agentQuestions)
          .where(
            and(
              eq(schema.agentQuestions.workspaceId, ids.workspace),
              eq(schema.agentQuestions.agentName, "Looper"),
              eq(schema.agentQuestions.outcome, "error"),
            ),
          )
      ).map((q) => [q.tool, q.detail]);

    await setLimit({ agentCallsPerMinute: 5 });
    try {
      // Eight at once: exactly five are answered, however they interleave.
      const burst = await Promise.all(Array.from({ length: 8 }, () => list(looper)));
      expect(burst.filter((r) => !r.isError)).toHaveLength(5);
      const refused = burst.filter((r) => r.isError);
      expect(refused).toHaveLength(3);
      for (const r of refused) {
        expect(r.structuredContent.error).toMatch(
          /^This token is over its limit of 5 calls a minute\. Wait \d+ seconds/,
        );
        expect(r.structuredContent.retryAfterSeconds).toBeGreaterThan(50);
        expect(r.structuredContent.retryAfterSeconds).toBeLessThanOrEqual(60);
      }
      // The log says so once, not once per call of the loop.
      expect(await refusals()).toEqual([
        [
          "list_metrics",
          expect.stringMatching(/^Over the limit of 5 calls a minute; told to wait /),
        ],
      ]);

      // Plain HTTP counts against the same limit, with the status a program looks for.
      const http = await app.request("/api/metrics/sql", {
        method: "POST",
        body: JSON.stringify({ metrics: ["gross_sales"] }),
        headers: { "content-type": "application/json", authorization: `Bearer ${looper}` },
      });
      expect(http.status).toBe(429);
      expect(Number(http.headers.get("retry-after"))).toBeGreaterThan(50);
      expect(((await http.json()) as { message: string }).message).toContain("over its limit");

      // Connecting and listing tools still work, and another agent is not held up.
      const tools = await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, {}, looper);
      expect(((await tools.json()) as { result: { tools: unknown[] } }).result.tools).toHaveLength(
        3,
      );
      expect((await list(other)).isError).toBe(false);

      // A minute after the window opened, the next one starts.
      await db
        .update(schema.apiTokens)
        .set({ windowStartedAt: new Date(Date.now() - 60_001) })
        .where(row);
      expect((await list(looper)).isError).toBe(false);
      const [after] = await db
        .select({ calls: schema.apiTokens.windowCalls })
        .from(schema.apiTokens)
        .where(row);
      expect(after?.calls).toBe(1);
      expect(await refusals()).toHaveLength(1);
    } finally {
      await setLimit(null);
    }

    // Without an override the default applies: the same token has room again.
    const calls = await Promise.all(Array.from({ length: 10 }, () => list(looper)));
    expect(calls.every((r) => !r.isError)).toBe(true);
  });

  it("refuses requests without a working token of the right scope", async (ctx) => {
    if (!reachable) return ctx.skip();
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    const none = await mcp(ping, {}, "");
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toMatch(/^Bearer /);
    expect((await mcp(ping, {}, `sfp_${"x".repeat(43)}`)).status).toBe(401);
    // A browser on another site cannot use a token it holds.
    expect((await mcp(ping, { origin: "https://evil.example" })).status).toBe(403);
    expect((await mcp(ping)).status).toBe(200);
    expect((await app.request("/api/mcp")).status).toBe(405);

    // A token without the scope is refused with 403.
    const other = `sfp_${randomBytes(32).toString("base64url")}`;
    await getSystemDb()
      .insert(schema.apiTokens)
      .values({
        workspaceId: ids.workspace,
        projectId: ids.project,
        name: "Runs only",
        prefix: other.slice(0, 10),
        hash: createHash("sha256").update(other).digest("hex"),
        scope: "runs:write",
      });
    expect((await mcp(ping, {}, other)).status).toBe(403);

    // An expired token stops working...
    const row = await tokenRow();
    await getSystemDb()
      .update(schema.apiTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.apiTokens.id, row?.id as string));
    expect((await mcp(ping)).status).toBe(401);
    await getSystemDb()
      .update(schema.apiTokens)
      .set({ expiresAt: new Date(Date.now() + 86_400_000) })
      .where(eq(schema.apiTokens.id, row?.id as string));
    expect((await mcp(ping)).status).toBe(200);
    // ...and so does a revoked one, at once.
    expect((await settings({ action: "revoke_token", tokenId: row?.id })).status).toBe(200);
    expect((await mcp(ping)).status).toBe(401);
  });
});
