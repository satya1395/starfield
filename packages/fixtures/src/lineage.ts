import type {
  LineageGraph,
  ModelColumns,
  ModelDetail,
  ModelRuns,
  ModelSql,
} from "@starfield/contracts";

/**
 * Mock payloads for the web app's MSW handlers and tests only. The API never serves these:
 * Lineage and Model detail read the ingested manifest (apps/api/src/lib/manifest.ts). The
 * shape mirrors the example dbt project in examples/acme-analytics-dbt.
 */

const t = (passed: number, warned = 0, failed = 0) => ({ passed, warned, failed });

export const mockLineageGraph: LineageGraph = {
  nodes: [
    {
      id: "raw_customers",
      uniqueId: "seed.acme_analytics.raw_customers",
      kind: "seed",
      materialization: "seed",
      folder: "",
      status: "ok",
      rows: 100,
      tests: t(0),
      hasTests: false,
    },
    {
      id: "raw_orders",
      uniqueId: "seed.acme_analytics.raw_orders",
      kind: "seed",
      materialization: "seed",
      folder: "",
      status: "ok",
      rows: 99,
      tests: t(0),
      hasTests: false,
    },
    {
      id: "raw_payments",
      uniqueId: "seed.acme_analytics.raw_payments",
      kind: "seed",
      materialization: "seed",
      folder: "",
      status: "ok",
      rows: 113,
      tests: t(0),
      hasTests: false,
    },
    {
      id: "stg_customers",
      uniqueId: "model.acme_analytics.stg_customers",
      kind: "model",
      materialization: "view",
      folder: "staging",
      status: "ok",
      rows: null,
      tests: t(2),
      hasTests: true,
    },
    {
      id: "stg_orders",
      uniqueId: "model.acme_analytics.stg_orders",
      kind: "model",
      materialization: "view",
      folder: "staging",
      status: "ok",
      rows: null,
      tests: t(3),
      hasTests: true,
    },
    {
      id: "stg_payments",
      uniqueId: "model.acme_analytics.stg_payments",
      kind: "model",
      materialization: "view",
      folder: "staging",
      status: "warn",
      rows: null,
      tests: t(2, 1),
      hasTests: true,
    },
    {
      id: "customers",
      uniqueId: "model.acme_analytics.customers",
      kind: "model",
      materialization: "table",
      folder: "marts",
      status: "ok",
      rows: 100,
      tests: t(3),
      hasTests: true,
    },
    {
      id: "orders",
      uniqueId: "model.acme_analytics.orders",
      kind: "model",
      materialization: "table",
      folder: "marts",
      status: "warn",
      rows: 99,
      tests: t(4, 1),
      hasTests: true,
    },
  ],
  edges: [
    { from: "raw_customers", to: "stg_customers" },
    { from: "raw_orders", to: "stg_orders" },
    { from: "raw_payments", to: "stg_payments" },
    { from: "stg_customers", to: "customers" },
    { from: "stg_orders", to: "customers" },
    { from: "stg_payments", to: "customers" },
    { from: "stg_orders", to: "orders" },
    { from: "stg_payments", to: "orders" },
  ],
  counts: { nodes: 8, models: 5, seeds: 3, snapshots: 0, sources: 0 },
  lastRun: { id: "run_4840", number: 4840, when: "2h ago" },
  environment: "prod",
};

export function mockModelDetail(model: string, env = "prod"): ModelDetail | null {
  const node = mockLineageGraph.nodes.find((n) => n.id === model);
  if (!node) return null;
  const warn = node.status === "warn";
  const up = mockLineageGraph.edges.filter((e) => e.to === model).map((e) => e.from);
  const down = mockLineageGraph.edges.filter((e) => e.from === model).map((e) => e.to);
  const status = (id: string) =>
    mockLineageGraph.nodes.find((n) => n.id === id)?.status ?? "unknown";
  return {
    id: node.id,
    uniqueId: node.uniqueId,
    kind: node.kind,
    materialization: node.materialization,
    folder: node.folder,
    path: node.kind === "seed" ? `seeds/${node.id}.csv` : `models/${node.folder}/${node.id}.sql`,
    schema: "prod",
    description: model === "orders" ? "One row per order with the payment total." : "",
    owner: model === "orders" ? "Analytics Engineering" : "",
    tags: model === "orders" ? ["nightly"] : [],
    selector: `+${node.id}`,
    github: `https://github.com/acme/analytics/blob/main/models/${node.folder}/${node.id}.sql`,
    decision: {
      tone: warn ? "warn" : "ok",
      title: `Built 2h ago in 3.1s${node.rows === null ? "" : ` · ${node.rows} rows`} · ${node.tests.passed} of ${node.tests.passed + node.tests.warned} tests pass`,
      body: warn
        ? `relationships_${node.id}_customer_id found 9 rows.`
        : "Every test on this node passes.",
      run: { id: "run_4840", number: 4840 },
      failing: warn ? { test: `relationships_${node.id}_customer_id`, rows: 9, model } : null,
    },
    facts: [
      { key: "Schema", value: "prod", mono: true },
      { key: "Materialized", value: node.materialization, mono: false },
      { key: "Rows", value: node.rows === null ? "—" : String(node.rows), mono: true },
    ],
    neighbours: [
      ...up.map((id) => ({ id, direction: "upstream" as const, status: status(id) })),
      ...down.map((id) => ({ id, direction: "downstream" as const, status: status(id) })),
    ],
    history: (warn ? ["ok", "ok", "ok", "warn", "warn"] : ["ok", "ok", "ok", "ok", "ok"]).map(
      (status, i) => ({ number: 4836 + i, status: status as "ok" | "warn" }),
    ),
    historyNote: warn ? "Warning since Sat 06:00." : "5 clean builds.",
    counts: { columns: 3, runs: 2 },
    environment: env,
  };
}

export const mockModelColumns: ModelColumns = {
  columns: [
    {
      name: "order_id",
      type: "integer",
      description: "Primary key.",
      tests: [
        { label: "unique", tone: "ok" },
        { label: "not_null", tone: "ok" },
      ],
    },
    {
      name: "customer_id",
      type: "integer",
      description: "Customer who placed the order.",
      tests: [{ label: "relationships → customers", tone: "warn" }],
    },
    { name: "order_date", type: "date", description: "", tests: [] },
  ],
  untested: 1,
  suggested: ["not_null(order_date)"],
};

export const mockModelRuns: ModelRuns = {
  rows: [
    {
      runId: "run_4840",
      number: 4840,
      job: "local_build",
      status: "warn",
      result: "OK",
      durationMs: 3100,
      rows: 99,
      when: "2h ago",
    },
    {
      runId: "run_4839",
      number: 4839,
      job: "local_build",
      status: "ok",
      result: "OK",
      durationMs: 2900,
      rows: 99,
      when: "Yesterday 06:00",
    },
  ],
  page: 1,
  pages: 1,
  total: 2,
};

export const mockModelSql: ModelSql = {
  path: "models/marts/orders.sql",
  source: "select * from {{ ref('stg_orders') }}",
  compiled: 'select * from "analytics"."prod"."stg_orders"',
  run: { id: "run_4840", number: 4840 },
};
