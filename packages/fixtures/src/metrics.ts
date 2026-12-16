import type {
  MetricDetail,
  MetricHealth,
  MetricHealthState,
  MetricHistoryPoint,
  MetricLineageStep,
  MetricList,
  MetricSummary,
} from "@starfield/contracts";

/**
 * The metric layer of acme-analytics, as the Metrics screen shows it: one metric in each health
 * state, built on the example project's models. Production only; other environments have no runs
 * of their own here, so every metric there has never built.
 */

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const run = (number: number, minutesAgo: number) => ({
  id: `run_${number}`,
  number,
  at: at(minutesAgo),
});

/** 14 finished runs, oldest first: healthy throughout, then whatever `tail` says. */
const history = (...tail: MetricHealthState[]): MetricHistoryPoint[] => {
  const states: MetricHealthState[] = [
    ...Array<MetricHealthState>(14 - tail.length).fill("healthy"),
    ...tail,
  ];
  return states.map((state, i) => ({ run: 4799 + i, state }));
};

const healthy: MetricHealth = {
  state: "healthy",
  reason: null,
  lastBuild: run(4812, 18),
  trueUpTo: null,
};

interface Definition extends MetricSummary {
  formula: string;
  filter: string;
  timeDimension: string;
  dimensions: string[];
  inputs: string[];
  owner: string;
}

const definitions: Definition[] = [
  {
    name: "net_sales",
    label: "Net sales",
    description: "Gross sales minus returned sales.",
    type: "derived",
    models: ["orders"],
    health: {
      state: "old_data",
      reason: "not_null_stg_orders_customer_id failed on 214 rows.",
      lastBuild: run(4812, 18),
      trueUpTo: run(4808, 1450),
    },
    history: history("old_data", "old_data", "old_data", "old_data"),
    formula: "gross_sales - returned_sales",
    filter: "",
    timeDimension: "order_date",
    dimensions: ["status"],
    inputs: ["gross_sales", "returned_sales"],
    owner: "Finance",
  },
  {
    name: "new_customers",
    label: "New customers",
    description: "Customers placing their first order.",
    type: "simple",
    models: ["customers"],
    health: {
      state: "broken",
      reason: "customers does not compile.",
      lastBuild: run(4812, 18),
      trueUpTo: null,
    },
    history: history("broken"),
    formula: "count(distinct customer_id)",
    filter: "",
    timeDimension: "first_order",
    dimensions: [],
    inputs: [],
    owner: "Growth",
  },
  {
    name: "gross_sales",
    label: "Gross sales",
    description: "What customers paid, before refunds.",
    type: "simple",
    models: ["orders"],
    health: {
      state: "failed_test",
      reason: "not_null_orders_amount failed on 3 rows.",
      lastBuild: run(4812, 18),
      trueUpTo: null,
    },
    history: history("failed_test", "failed_test"),
    formula: "sum(amount)",
    filter: "",
    timeDimension: "order_date",
    dimensions: ["status"],
    inputs: [],
    owner: "Data Platform",
  },
  {
    name: "average_order",
    label: "Average order",
    description: "Gross sales for each order.",
    type: "ratio",
    models: ["orders"],
    health: {
      state: "test_warning",
      reason: "relationships_orders_customer_id warned on 2 rows.",
      lastBuild: run(4812, 18),
      trueUpTo: null,
    },
    history: history("test_warning"),
    formula: "gross_sales / orders_placed",
    filter: "",
    timeDimension: "order_date",
    dimensions: ["status"],
    inputs: ["gross_sales", "orders_placed"],
    owner: "Data Platform",
  },
  {
    name: "orders_placed",
    label: "Orders placed",
    description: "Orders customers placed.",
    type: "simple",
    models: ["orders"],
    health: healthy,
    history: history(),
    formula: "count(order_id)",
    filter: "",
    timeDimension: "order_date",
    dimensions: ["status"],
    inputs: [],
    owner: "Data Platform",
  },
  {
    name: "returned_sales",
    label: "Returned sales",
    description: "Sales on orders that were returned.",
    type: "simple",
    models: ["orders"],
    health: healthy,
    history: history(),
    formula: "sum(amount)",
    filter: "{{ Dimension('order__status') }} = 'returned'",
    timeDimension: "order_date",
    dimensions: ["status"],
    inputs: [],
    owner: "Data Platform",
  },
];

const step = (over: Partial<MetricLineageStep> & { name: string }): MetricLineageStep => ({
  kind: "model",
  materialization: "view",
  status: "ok",
  at: at(18),
  loadedAt: null,
  tests: { passed: 2, warned: 0, failed: 0 },
  problems: [],
  ...over,
});

const lineageOf = (d: Definition): MetricLineageStep[] => [
  step({
    name: "stripe.payments",
    kind: "source",
    materialization: "source",
    loadedAt: at(12),
    tests: { passed: 0, warned: 0, failed: 0 },
  }),
  step({ name: "stg_payments" }),
  d.health.state === "old_data"
    ? step({
        name: "stg_orders",
        status: "ok",
        tests: { passed: 2, warned: 0, failed: 1 },
        problems: [{ test: "not_null_stg_orders_customer_id", status: "fail", rows: 214 }],
      })
    : step({ name: "stg_orders" }),
  step({
    name: "orders",
    materialization: "table",
    status: d.health.state === "old_data" ? "skipped" : "ok",
    tests:
      d.health.state === "failed_test"
        ? { passed: 2, warned: 0, failed: 1 }
        : d.health.state === "test_warning"
          ? { passed: 2, warned: 1, failed: 0 }
          : { passed: 3, warned: 0, failed: 0 },
    problems:
      d.health.state === "failed_test"
        ? [{ test: "not_null_orders_amount", status: "fail", rows: 3 }]
        : d.health.state === "test_warning"
          ? [{ test: "relationships_orders_customer_id", status: "warn", rows: 2 }]
          : [],
  }),
  ...(d.models.includes("customers")
    ? [
        step({
          name: "customers",
          materialization: "table",
          status: d.health.state === "broken" ? "fail" : "ok",
          tests: { passed: 0, warned: 0, failed: 0 },
        }),
      ]
    : []),
];

const ORDER: MetricHealthState[] = ["broken", "old_data", "failed_test", "test_warning", "healthy"];

const environmentName = (env: string) =>
  env === "prod" ? "Production" : env === "staging" ? "Staging" : env;

/** A metric in an environment with no runs of its own: never built there. */
const unbuilt = (d: Definition, env: string): Definition => ({
  ...d,
  health: {
    state: "broken",
    reason: `${d.models[0]} has never built successfully in ${environmentName(env)}.`,
    lastBuild: null,
    trueUpTo: null,
  },
  history: [],
});

const inEnv = (env: string) => definitions.map((d) => (env === "prod" ? d : unbuilt(d, env)));

export function metricsList(env: string): MetricList {
  const metrics = inEnv(env)
    .map(
      ({ formula, filter, timeDimension, dimensions, inputs, owner, ...summary }): MetricSummary =>
        summary,
    )
    .sort(
      (a, b) =>
        ORDER.indexOf(a.health.state) - ORDER.indexOf(b.health.state) ||
        a.name.localeCompare(b.name),
    );
  const counts = Object.fromEntries(ORDER.map((s) => [s, 0])) as Record<MetricHealthState, number>;
  for (const m of metrics) counts[m.health.state] += 1;
  return {
    environment: { slug: env, name: environmentName(env) },
    lastRun: env === "prod" ? { id: "run_4812", number: 4812 } : null,
    counts,
    metrics,
  };
}

export function metricDetail(name: string, env: string): MetricDetail | null {
  const d = inEnv(env).find((x) => x.name === name);
  if (!d) return null;
  return {
    ...d,
    file: "models/marts/metrics.yml",
    environment: { slug: env, name: environmentName(env) },
    // Nothing has run in another environment: no builds, no tests, no freshness checks.
    lineage:
      env === "prod"
        ? lineageOf(d)
        : lineageOf(d).map((step) => ({
            ...step,
            status: "unknown" as const,
            at: null,
            loadedAt: null,
            tests: { passed: 0, warned: 0, failed: 0 },
            problems: [],
          })),
  };
}

// --- Seed ----------------------------------------------------------------------------------------

/**
 * The metric layer the database seed writes for acme-analytics, with the build results that give
 * each metric its health. Production's daily and weekly builds carry results; the story ends in
 * run 4812, the failed daily build:
 *
 * - `unique_stg_payments_payment_id` fails, so dbt skips `orders`: its metrics have Old data, true
 *   up to run 4808 (yesterday 14:22), and `payments_captured` on `stg_payments` has a Failed test.
 * - `accepted_values_stg_orders_channel` warns: `new_customers` has a Test warning.
 * - `rpt_cohorts` stops compiling: `customer_retention` is Broken.
 * - `stg_customers` and `dim_products` build cleanly: their metrics are Healthy.
 *
 * Run 4794, a week ago, warned on `accepted_values_payments_status`, so the history is not flat.
 */
const PKG = "acme_analytics";
const mid = (name: string) => `model.${PKG}.${name}`;
const sid = (name: string) => `source.${PKG}.${name}`;

export interface SeedGraphNode {
  uniqueId: string;
  name: string;
  materialization: string;
  path: string;
  upstream: string[];
}

export interface SeedResult {
  uniqueId: string;
  type: "model" | "test";
  name: string;
  status: string;
  failures: number | null;
  message: string;
}

const seedGraph: SeedGraphNode[] = [
  ...["shopify.orders", "shopify.customers", "shopify.products", "stripe.payments"].map((n) => ({
    uniqueId: sid(n),
    name: n,
    materialization: "source",
    path: `models/staging/${n.split(".")[0]}/_sources.yml`,
    upstream: [],
  })),
  {
    uniqueId: mid("stg_orders"),
    name: "stg_orders",
    materialization: "view",
    path: "models/staging/stg_orders.sql",
    upstream: [sid("shopify.orders")],
  },
  {
    uniqueId: mid("stg_customers"),
    name: "stg_customers",
    materialization: "view",
    path: "models/staging/stg_customers.sql",
    upstream: [sid("shopify.customers")],
  },
  {
    uniqueId: mid("stg_payments"),
    name: "stg_payments",
    materialization: "view",
    path: "models/staging/stg_payments.sql",
    upstream: [sid("stripe.payments")],
  },
  {
    uniqueId: mid("dim_products"),
    name: "dim_products",
    materialization: "table",
    path: "models/marts/dim_products.sql",
    upstream: [sid("shopify.products")],
  },
  {
    uniqueId: mid("orders"),
    name: "orders",
    materialization: "table",
    path: "models/marts/orders.sql",
    upstream: [mid("stg_orders"), mid("stg_payments")],
  },
  {
    uniqueId: mid("customers"),
    name: "customers",
    materialization: "table",
    path: "models/marts/customers.sql",
    upstream: [mid("stg_customers"), mid("stg_orders")],
  },
  {
    uniqueId: mid("rpt_cohorts"),
    name: "rpt_cohorts",
    materialization: "table",
    path: "models/marts/rpt_cohorts.sql",
    upstream: [mid("customers")],
  },
];

/** Tests on the chain, by the node they check, in the order dbt runs them after it. */
const seedTests: Record<string, string[]> = {
  stg_orders: ["unique_stg_orders_order_id", "accepted_values_stg_orders_channel"],
  stg_payments: ["unique_stg_payments_payment_id", "accepted_values_payments_status"],
  orders: [
    "accepted_values_orders_status",
    "not_null_orders_customer_id",
    "relationships_orders_customer_id__customers",
  ],
};

const BUILD_ORDER = [
  "stg_customers",
  "stg_orders",
  "stg_payments",
  "dim_products",
  "orders",
  "customers",
  "rpt_cohorts",
];

/** Production builds that wrote results, oldest first. */
const seedBuilds = [4794, 4798, 4802, 4804, 4807, 4808, 4812];

function seedResults(run: number): SeedResult[] {
  const out: SeedResult[] = [];
  const skipped = new Set<string>();
  const testOutcome = (test: string): [string, number] => {
    if (run === 4812 && test === "unique_stg_payments_payment_id") return ["fail", 214];
    if (run === 4812 && test === "accepted_values_stg_orders_channel") return ["warn", 3];
    if (run === 4794 && test === "accepted_values_payments_status") return ["warn", 2];
    return ["pass", 0];
  };
  for (const name of BUILD_ORDER) {
    const node = seedGraph.find((n) => n.name === name) as SeedGraphNode;
    const blocked = node.upstream.some((u) => skipped.has(u));
    const broken = run === 4812 && name === "rpt_cohorts";
    const status = blocked ? "skipped" : broken ? "error" : "success";
    if (status !== "success") skipped.add(node.uniqueId);
    out.push({
      uniqueId: node.uniqueId,
      type: "model",
      name,
      status,
      failures: null,
      message: broken
        ? "Compilation Error in model rpt_cohorts (models/marts/rpt_cohorts.sql)\n  Model 'model.acme_analytics.rpt_cohorts' depends on a node named 'int_customer_months' which was not found"
        : status === "skipped"
          ? "SKIP relation because an upstream test failed"
          : "OK",
    });
    for (const test of seedTests[name] ?? []) {
      const [s, rows] = status === "success" ? testOutcome(test) : ["skipped", 0];
      out.push({
        uniqueId: `test.${PKG}.${test}`,
        type: "test",
        name: test,
        status: s,
        failures: s === "skipped" ? null : rows,
        message:
          s === "fail" || s === "warn" ? `Got ${rows} results, configured to ${s} if != 0` : "",
      });
      // dbt build skips what depends on a node whose test failed.
      if (s === "fail") skipped.add(node.uniqueId);
    }
  }
  return out;
}

const metricRow = (
  name: string,
  over: Partial<Definition> & { models: string[] },
): Omit<Definition, "health" | "history" | "models"> & {
  uniqueId: string;
  file: string;
  models: string[];
} => ({
  name,
  uniqueId: `metric.${PKG}.${name}`,
  label: name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
  description: "",
  type: "simple",
  formula: "",
  filter: "",
  timeDimension: "",
  dimensions: [],
  inputs: [],
  owner: "Data Platform",
  file: "models/marts/metrics.yml",
  ...over,
  models: over.models.map(mid),
});

export const metricSeed = {
  graph: seedGraph,
  builds: seedBuilds,
  results: seedResults,
  metrics: [
    metricRow("gross_sales", {
      description: "What customers paid, before refunds.",
      formula: "sum(amount)",
      timeDimension: "order_date",
      dimensions: ["status", "channel"],
      models: ["orders"],
      owner: "Finance",
    }),
    metricRow("orders_placed", {
      description: "Orders customers placed.",
      formula: "count(order_id)",
      timeDimension: "order_date",
      dimensions: ["status", "channel"],
      models: ["orders"],
    }),
    metricRow("average_order", {
      description: "Gross sales for each order.",
      type: "ratio",
      formula: "gross_sales / orders_placed",
      timeDimension: "order_date",
      dimensions: ["status", "channel"],
      inputs: ["gross_sales", "orders_placed"],
      models: ["orders"],
      owner: "Finance",
    }),
    metricRow("payments_captured", {
      description: "Card payments Stripe captured.",
      formula: "sum(amount)",
      filter: "{{ Dimension('payment__status') }} = 'captured'",
      timeDimension: "created_at",
      dimensions: ["payment_method"],
      models: ["stg_payments"],
      owner: "Finance",
    }),
    metricRow("new_customers", {
      description: "Customers placing their first order.",
      formula: "count(distinct customer_id)",
      timeDimension: "first_order",
      dimensions: ["channel"],
      models: ["customers"],
      owner: "Growth",
    }),
    metricRow("customer_retention", {
      description: "Share of a month's new customers who order again within 90 days.",
      type: "ratio",
      formula: "retained_customers / cohort_customers",
      timeDimension: "cohort_month",
      inputs: ["retained_customers", "cohort_customers"],
      models: ["rpt_cohorts"],
      owner: "Growth",
    }),
    metricRow("signups", {
      description: "Shop accounts created.",
      formula: "count(customer_id)",
      timeDimension: "created_at",
      models: ["stg_customers"],
      owner: "Growth",
    }),
    metricRow("products_listed", {
      description: "Products live in the shop.",
      formula: "count(distinct product_id)",
      filter: "{{ Dimension('product__is_active') }}",
      timeDimension: "updated_at",
      dimensions: ["category"],
      models: ["dim_products"],
    }),
  ],
};
