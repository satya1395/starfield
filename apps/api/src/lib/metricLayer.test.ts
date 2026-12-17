import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MetricRunRef } from "@starfield/contracts";
import { describe, expect, it } from "vitest";
import {
  type GraphNode,
  lineageSteps,
  metricHealth,
  type NodeState,
  parseMetrics,
  semanticTables,
  type TestState,
} from "./metricLayer";

const manifest: unknown = JSON.parse(
  readFileSync(resolve(__dirname, "__fixtures__", "manifest.metrics.json"), "utf8"),
);

describe("parseMetrics", () => {
  const metrics = parseMetrics(manifest);
  const metric = (name: string) => {
    const m = metrics.find((x) => x.name === name);
    if (!m) throw new Error(`${name} missing`);
    return m;
  };

  it("reads every metric of the example project", () => {
    expect(metrics.map((m) => m.name)).toEqual([
      "average_order",
      "gross_sales",
      "net_sales",
      "new_customers",
      "orders_placed",
      "returned_sales",
    ]);
  });

  it("writes a simple metric as its aggregation, with its model and dimensions", () => {
    expect(metric("gross_sales")).toMatchObject({
      uniqueId: "metric.acme_analytics.gross_sales",
      label: "Gross sales",
      description: "What customers paid, before refunds.",
      type: "simple",
      formula: "sum(amount)",
      filter: "",
      timeDimension: "order_date",
      dimensions: ["status"],
      models: ["model.acme_analytics.orders"],
      inputs: [],
      owner: "Data Platform",
      file: "models/marts/metrics.yml",
    });
    expect(metric("new_customers").formula).toBe("count(distinct customer_id)");
    expect(metric("new_customers").models).toEqual(["model.acme_analytics.customers"]);
  });

  it("keeps a metric's own filter", () => {
    expect(metric("returned_sales").filter).toBe("{{ Dimension('order__status') }} = 'returned'");
  });

  it("follows ratio and derived metrics to the models under their inputs", () => {
    expect(metric("average_order")).toMatchObject({
      type: "ratio",
      formula: "gross_sales / orders_placed",
      inputs: ["gross_sales", "orders_placed"],
      models: ["model.acme_analytics.orders"],
      timeDimension: "order_date",
    });
    expect(metric("net_sales")).toMatchObject({
      type: "derived",
      formula: "gross_sales - returned_sales",
      inputs: ["gross_sales", "returned_sales"],
      models: ["model.acme_analytics.orders"],
      owner: "Finance",
    });
  });

  it("finds no metrics in a manifest without a semantic layer", () => {
    expect(parseMetrics({ nodes: {} })).toEqual([]);
    expect(parseMetrics(null)).toEqual([]);
  });
});

// raw_orders (seed) → stg_orders → orders ← stg_payments
describe("semanticTables", () => {
  it("names the model behind each table a metric can read, and never a source", () => {
    const model = (name: string, more: object = {}) => ({
      resource_type: "model",
      name,
      relation_name: `"db"."marts"."${name}"`,
      ...more,
    });
    const on = (name: string) => ({
      node_relation: { relation_name: `"db"."marts"."${name}"` },
      depends_on: { nodes: [`model.p.${name}`] },
    });
    const tables = semanticTables({
      nodes: {
        "model.p.orders": model("orders"),
        "model.p.days": model("days", { time_spine: { standard_granularity_column: "d" } }),
        "model.p.metricflow_time_spine": model("metricflow_time_spine"),
        "model.p.unused": model("unused"),
      },
      // Another project reads the same table as a source, under another name.
      sources: {
        "source.p.shop.sales": { name: "sales", relation_name: '"db"."marts"."orders"' },
      },
      semantic_models: { "semantic_model.p.orders": on("orders") },
    });
    expect(tables).toEqual({
      '"db"."marts"."orders"': "model.p.orders",
      '"db"."marts"."days"': "model.p.days",
      '"db"."marts"."metricflow_time_spine"': "model.p.metricflow_time_spine",
    });
    expect(semanticTables({})).toEqual({});
  });
});

const node = (name: string, upstream: string[] = [], kind: GraphNode["kind"] = "model") => ({
  uniqueId: `${kind}.acme.${name}`,
  name,
  kind,
  materialization: kind === "seed" ? "seed" : "table",
  upstream: upstream.map((u) => (u.startsWith("raw_") ? `seed.acme.${u}` : `model.acme.${u}`)),
});
const graph = new Map<string, GraphNode>(
  [
    node("raw_orders", [], "seed"),
    node("stg_orders", ["raw_orders"]),
    node("stg_payments"),
    node("orders", ["stg_orders", "stg_payments"]),
  ].map((n) => [n.uniqueId, n]),
);
const run = (number: number): MetricRunRef => ({
  id: `run_${number}`,
  number,
  at: `2026-12-${String(number).padStart(2, "0")}T06:00:00.000Z`,
});
const ok = (number: number): NodeState => ({
  latest: { status: "success", message: "", run: run(number) },
  lastGood: run(number),
});
const allOk = (number: number) =>
  new Map(["raw_orders", "stg_orders", "stg_payments", "orders"].map((n) => [n, ok(number)]));
const test = (name: string, model: string, status: string, failures = 0): TestState => ({
  name,
  model,
  status,
  failures,
  message: "",
});
const health = (states: Map<string, NodeState>, tests: TestState[] = []) =>
  metricHealth({
    models: ["model.acme.orders"],
    graph,
    states,
    tests,
    environment: "Production",
  });

describe("metricHealth", () => {
  it("is healthy when everything it reads built and passed", () => {
    expect(health(allOk(9), [test("not_null_orders_amount", "orders", "pass")])).toEqual({
      state: "healthy",
      reason: null,
      lastBuild: run(9),
      trueUpTo: null,
    });
  });

  it("warns when a warn-level test on a model upstream warned", () => {
    expect(health(allOk(9), [test("accepted_values_stg_orders", "stg_orders", "warn", 3)])).toEqual(
      expect.objectContaining({
        state: "test_warning",
        reason: "accepted_values_stg_orders warned on 3 rows.",
      }),
    );
  });

  it("is failed_test when its model built but an error-level test on it failed", () => {
    expect(
      health(allOk(9), [
        test("accepted_values_stg_orders", "stg_orders", "warn", 3),
        test("not_null_orders_customer_id", "orders", "fail", 214),
      ]),
    ).toEqual(
      expect.objectContaining({
        state: "failed_test",
        reason: "not_null_orders_customer_id failed on 214 rows.",
        trueUpTo: null,
      }),
    );
  });

  it("is old_data, true up to the last good build, when a model it needs was skipped", () => {
    const states = allOk(9);
    states.set("stg_orders", {
      latest: { status: "success", message: "", run: run(12) },
      lastGood: run(12),
    });
    states.set("orders", {
      latest: { status: "skipped", message: "", run: run(12) },
      lastGood: run(8),
    });
    expect(
      health(states, [test("not_null_stg_orders_customer_id", "stg_orders", "fail", 214)]),
    ).toEqual({
      state: "old_data",
      reason: "not_null_stg_orders_customer_id failed on 214 rows.",
      lastBuild: run(12),
      trueUpTo: run(8),
    });
  });

  it("is never true up to a build newer than the metric's own table", () => {
    // Run 1 builds everything; run 2 rebuilds only stg_payments; run 3 fails it. orders still
    // holds run 1's data, so that is what the metric is true up to, not run 2.
    const states = allOk(1);
    states.set("stg_payments", {
      latest: { status: "error", message: "Database Error", run: run(3) },
      lastGood: run(2),
    });
    expect(health(states)).toEqual(
      expect.objectContaining({ state: "old_data", trueUpTo: run(1) }),
    );
  });

  it("names the failed model when no test explains it", () => {
    const states = allOk(9);
    states.set("stg_payments", {
      latest: { status: "error", message: "Database Error\n  division by zero", run: run(12) },
      lastGood: run(7),
    });
    expect(health(states)).toEqual(
      expect.objectContaining({
        state: "old_data",
        reason: "stg_payments failed: Database Error.",
        trueUpTo: run(7),
      }),
    );
  });

  it("is broken when its model never built, does not compile, or is gone", () => {
    const never = allOk(9);
    never.set("orders", {
      latest: { status: "error", message: "boom", run: run(9) },
      lastGood: null,
    });
    expect(health(never).reason).toBe("orders has never built successfully in Production.");

    const compile = allOk(9);
    compile.set("orders", {
      latest: { status: "error", message: "Compilation Error in model orders", run: run(10) },
      lastGood: run(9),
    });
    expect(health(compile)).toEqual(
      expect.objectContaining({ state: "broken", reason: "orders does not compile." }),
    );

    expect(
      metricHealth({
        models: ["model.acme.gone"],
        graph,
        states: allOk(9),
        tests: [],
        environment: "Production",
      }),
    ).toEqual(expect.objectContaining({ state: "broken", reason: "gone is not in the project." }));
  });
});

describe("lineageSteps", () => {
  it("says when a source upstream last loaded", () => {
    const withSource = new Map(graph);
    withSource.set("source.acme.shop.orders", {
      uniqueId: "source.acme.shop.orders",
      name: "shop.orders",
      kind: "source",
      materialization: "source",
      upstream: [],
    });
    const stg = withSource.get("model.acme.stg_orders") as GraphNode;
    withSource.set(stg.uniqueId, {
      ...stg,
      upstream: [...stg.upstream, "source.acme.shop.orders"],
    });
    const steps = lineageSteps({
      models: ["model.acme.orders"],
      graph: withSource,
      states: allOk(9),
      tests: [],
      loads: new Map([["shop.orders", "2026-12-09T05:48:00.000Z"]]),
    });
    expect(steps.find((x) => x.kind === "source")).toEqual(
      expect.objectContaining({
        name: "shop.orders",
        kind: "source",
        loadedAt: "2026-12-09T05:48:00.000Z",
      }),
    );
    expect(steps.find((x) => x.name === "orders")?.loadedAt).toBeNull();
  });

  it("lists what a metric reads, sources first, with each step's tests", () => {
    const steps = lineageSteps({
      models: ["model.acme.orders"],
      graph,
      states: allOk(9),
      tests: [test("not_null_orders_customer_id", "orders", "fail", 214)],
    });
    expect(steps.map((s) => s.name)).toEqual([
      "raw_orders",
      "stg_payments",
      "stg_orders",
      "orders",
    ]);
    expect(steps.at(-1)).toEqual(
      expect.objectContaining({
        status: "ok",
        tests: { passed: 0, warned: 0, failed: 1 },
        problems: [{ test: "not_null_orders_customer_id", status: "fail", rows: 214 }],
      }),
    );
  });
});
