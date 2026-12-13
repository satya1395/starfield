import type {
  TestDetail,
  TestSummary,
  TestsAction,
  TestsPage,
  UncoveredModel,
} from "@starfield/contracts";
import { testFile } from "./tests";

type Seed = [
  string,
  string,
  TestSummary["type"],
  TestSummary["status"],
  string,
  number,
  string,
  string,
  [string, string][],
];
const seeds: Seed[] = [
  [
    "not_null_orders_customer_id",
    "orders",
    "not_null",
    "fail",
    "error",
    214,
    "ggggggggggggff",
    "Every order must reference a customer. Failing rows are usually guest checkouts that arrived before the customer record synced.",
    [
      ["severity", "error"],
      ["error_if", "!= 0"],
      ["where", "order_date >= dateadd(day, -30, current_date)"],
    ],
  ],
  [
    "unique_stg_payments_payment_id",
    "stg_payments",
    "unique",
    "fail",
    "error",
    3,
    "gggggggggggggf",
    "Stripe payment ids must be unique after de-duplication of webhook retries.",
    [
      ["severity", "error"],
      ["error_if", "!= 0"],
    ],
  ],
  [
    "relationships_orders_customer_id__customers",
    "orders",
    "relationships",
    "warn",
    "warn",
    9,
    "ggggwggggggggw",
    "Orphaned customer references. Warn-level while the CRM backfill runs.",
    [
      ["severity", "warn"],
      ["warn_if", "> 0"],
      ["error_if", "> 50"],
    ],
  ],
  [
    "accepted_values_payments_status",
    "stg_payments",
    "accepted_values",
    "warn",
    "warn",
    2,
    "ggggggggggggfw",
    "Status must be one of succeeded, pending, failed, refunded.",
    [
      ["severity", "warn"],
      ["values", "succeeded, pending, failed, refunded"],
    ],
  ],
  [
    "dbt_expectations_expect_row_count_orders_daily",
    "orders_daily",
    "custom",
    "warn",
    "warn",
    1,
    "ggwggggwgggggw",
    "Daily row count must be within 20% of the 7-day trailing mean.",
    [
      ["severity", "warn"],
      ["tolerance", "0.2"],
    ],
  ],
  [
    "not_null_customers_email",
    "dim_customers",
    "not_null",
    "warn",
    "warn",
    4,
    "ggggggggggggww",
    "Email is required for lifecycle marketing joins.",
    [
      ["severity", "warn"],
      ["warn_if", "> 0"],
    ],
  ],
  [
    "accepted_values_orders_status",
    "orders",
    "accepted_values",
    "pass",
    "error",
    0,
    "gggggggggggggg",
    "Order status vocabulary.",
    [["severity", "error"]],
  ],
  [
    "unique_dim_customers_customer_id",
    "dim_customers",
    "unique",
    "pass",
    "error",
    0,
    "gggggggggggggg",
    "Primary key.",
    [["severity", "error"]],
  ],
  [
    "not_null_fct_orders_amount",
    "fct_orders",
    "not_null",
    "pass",
    "error",
    0,
    "gggggfggggfggg",
    "Amount is required for revenue reporting. Intermittent failures track late FX-rate loads.",
    [["severity", "error"]],
  ],
  [
    "unique_fct_payments_payment_id",
    "fct_payments",
    "unique",
    "pass",
    "error",
    0,
    "gggggggggggggg",
    "Primary key.",
    [["severity", "error"]],
  ],
  [
    "relationships_fct_orders_customer_id__dim_customers",
    "fct_orders",
    "relationships",
    "pass",
    "error",
    0,
    "ggfgggggfggggg",
    "Fact-to-dimension integrity. Flaky while dim_customers rebuilds.",
    [["severity", "error"]],
  ],
  [
    "dbt_utils_expression_is_true_fct_orders",
    "fct_orders",
    "custom",
    "pass",
    "error",
    0,
    "gggggggggggggg",
    "net_amount = gross_amount - discount - refund.",
    [["severity", "error"]],
  ],
  [
    "not_null_dim_dates_date_day",
    "dim_dates",
    "not_null",
    "pass",
    "error",
    0,
    "gggggggggggggg",
    "Calendar spine.",
    [["severity", "error"]],
  ],
  [
    "unique_stg_orders_order_id",
    "stg_orders",
    "unique",
    "pass",
    "error",
    0,
    "gggggggggggggg",
    "Primary key.",
    [["severity", "error"]],
  ],
  [
    "accepted_values_stg_orders_channel",
    "stg_orders",
    "accepted_values",
    "pass",
    "warn",
    0,
    "ggggggggggfggg",
    "Channel vocabulary. A new channel appeared once and was added.",
    [["severity", "warn"]],
  ],
  [
    "source_freshness_stripe_payments",
    "stripe.payments",
    "custom",
    "pass",
    "warn_after 2h",
    0,
    "gggggggggggggg",
    "Source loaded within 2 hours.",
    [
      ["warn_after", "2h"],
      ["error_after", "12h"],
    ],
  ],
];

const resultOf = (c: string): "fail" | "warn" | "pass" =>
  c === "f" ? "fail" : c === "w" ? "warn" : "pass";
const isFlaky = (h: string) => (h.match(/f/g)?.length ?? 0) >= 2 && h.endsWith("g");

/** The list half plus the on-expand half; the API serves them from two endpoints. */
type SeededTest = TestSummary & TestDetail;

const tests: SeededTest[] = seeds.map(
  ([name, model, type, status, severity, rows, history, description, config], i) => ({
    name,
    model,
    type,
    status,
    severity,
    rows,
    lastRun: i === seeds.length - 1 ? "38 min ago" : "18 min ago",
    history,
    muted: false,
    flaky: isFlaky(history),
    description,
    file: testFile(name),
    owner: model.startsWith("stg_") || model.includes(".") ? "@data-platform" : "@analytics-eng",
    config: config.map(([key, value]) => ({ key, value })),
    recent: [
      { run: "#4812", runId: "run_4812", result: status, when: "18 min ago" },
      {
        run: "#4808",
        runId: "run_4808",
        result: resultOf(history[12] ?? "g"),
        when: "Yesterday 14:22",
      },
      {
        run: "#4807",
        runId: "run_4807",
        result: resultOf(history[11] ?? "g"),
        when: "Yesterday 06:00",
      },
    ],
  }),
);

let uncovered: UncoveredModel[] = [
  {
    model: "int_sessions",
    materialization: "ephemeral",
    folder: "intermediate",
    downstream: 4,
    suggested: ["unique session_id", "not_null session_id"],
  },
  {
    model: "stg_hubspot_deals",
    materialization: "view",
    folder: "staging/hubspot",
    downstream: 3,
    suggested: ["unique deal_id", "not_null deal_id", "accepted_values stage"],
  },
  {
    model: "stg_zendesk_tickets",
    materialization: "view",
    folder: "staging/zendesk",
    downstream: 2,
    suggested: ["unique ticket_id", "not_null ticket_id"],
  },
  {
    model: "rpt_cohorts",
    materialization: "table",
    folder: "marts/growth",
    downstream: 0,
    suggested: ["not_null cohort_month", "expect_row_count"],
  },
  {
    model: "mart_finance",
    materialization: "table",
    folder: "marts/finance",
    downstream: 6,
    suggested: ["unique period_key", "not_null revenue"],
  },
  {
    model: "stg_ga4_events",
    materialization: "view",
    folder: "staging/ga4",
    downstream: 5,
    suggested: ["not_null event_id", "accepted_values event_name"],
  },
  {
    model: "dim_products",
    materialization: "table",
    folder: "marts/core",
    downstream: 7,
    suggested: ["unique product_id", "not_null product_id"],
  },
  {
    model: "int_fx_rates_daily",
    materialization: "view",
    folder: "intermediate",
    downstream: 3,
    suggested: ["unique date_currency", "not_null rate"],
  },
];
let covered = 118;

/** The full seeded rows, used by the database seed (the API serves the two halves separately). */
export const seededTests = tests;

const summaryOf = (t: SeededTest): TestSummary => ({
  name: t.name,
  model: t.model,
  type: t.type,
  status: t.status,
  severity: t.severity,
  rows: t.rows,
  lastRun: t.lastRun,
  history: t.history,
  muted: t.muted,
  flaky: t.flaky,
});

export function testsPage(env: string): TestsPage {
  // Tests are project-level state; a non-production environment has no results of its own.
  if (env !== "prod")
    return {
      tests: [],
      total: 0,
      modelsTotal: 0,
      covered: 0,
      lastFullRun: null,
      uncovered: [],
      scoped: false,
    };
  return {
    tests: tests.map(summaryOf),
    total: tests.length,
    modelsTotal: covered + uncovered.length,
    covered,
    lastFullRun: { id: "run_4812", number: 4812, when: "18 min ago" },
    uncovered,
    scoped: true,
  };
}

export function testDetail(name: string): TestDetail | null {
  const t = tests.find((x) => x.name === name);
  return t
    ? {
        description: t.description,
        file: t.file,
        owner: t.owner,
        config: t.config,
        recent: t.recent,
      }
    : null;
}

export function testsAction(body: TestsAction) {
  switch (body.action) {
    case "mute":
    case "unmute": {
      const t = tests.find((x) => x.name === body.test);
      if (t) t.muted = body.action === "mute";
      break;
    }
    // `rerun` and `run_all` queue a real run against the API; the mock has nothing to queue.
    case "rerun":
    case "run_all":
      return { ok: true, run: null };
    case "add_suggested": {
      const before = uncovered.length;
      uncovered = uncovered.filter((u) => u.model !== body.model);
      covered += before - uncovered.length;
      break;
    }
    case "add_all_suggested":
      covered += uncovered.length;
      uncovered = [];
      break;
  }
  return { ok: true, run: null };
}
