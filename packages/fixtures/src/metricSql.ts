import type {
  AgentRule,
  MetricHealthState,
  MetricPanelGrain,
  MetricPanelSql,
} from "@starfield/contracts";
import { isHeldBack } from "@starfield/contracts";
import { metricDetail } from "./metrics";

/**
 * The SQL of the mock metrics, in the shapes MetricFlow writes for Snowflake: one SELECT for a
 * simple metric, a join when the split is on another model, and subqueries for a ratio or a
 * derived metric.
 */
const COLUMNS: Record<string, string> = {
  gross_sales: "amount",
  orders_placed: "CASE WHEN order_id IS NOT NULL THEN 1 ELSE 0 END",
  returned_sales: "CASE WHEN status = 'returned' THEN amount END",
};
const COMBINED: Record<string, { of: [string, string]; sql: string }> = {
  net_sales: { of: ["gross_sales", "returned_sales"], sql: "gross_sales - returned_sales" },
  average_order: {
    of: ["gross_sales", "orders_placed"],
    sql: "CAST(gross_sales AS DOUBLE) / CAST(NULLIF(orders_placed, 0) AS DOUBLE)",
  },
};
const ORDER_SPLITS: MetricPanelSql["splits"] = [
  { name: "customer__first_order", label: "first_order", model: "customers", time: true },
  { name: "order__status", label: "status", model: "orders", time: false },
];

const list = (indent: string, items: string[]) =>
  items.map((x, i) => `${indent}${i ? ", " : ""}${x}`).join("\n");

function sqlOf(metric: string, grain: MetricPanelGrain, split: string | undefined): string {
  const period = grain === "total" ? "month" : grain;
  const joins = split === "customer__first_order";
  const column = (name: string) => (joins ? `orders_src_10000.${name}` : name);
  const onCustomers = metric === "new_customers";
  const groups = [
    ...(grain === "total"
      ? []
      : [
          {
            sql: `DATE_TRUNC('${grain}', ${onCustomers ? "first_order" : column("order_date")})`,
            as: `metric_time__${grain}`,
          },
        ]),
    ...(split === "order__status" ? [{ sql: "status", as: split }] : []),
    ...(joins
      ? [
          {
            sql: `DATE_TRUNC('${period}', customers_src_10000.first_order)`,
            as: `${split}__${period}`,
          },
        ]
      : []),
  ];
  const from = onCustomers
    ? "FROM analytics.marts.customers customers_src_10000"
    : "FROM analytics.marts.orders orders_src_10000";
  const join = joins
    ? "\nLEFT OUTER JOIN\n  analytics.marts.customers customers_src_10000\nON\n  orders_src_10000.customer_id = customers_src_10000.customer_id"
    : "";
  const named = groups.map((g) => `${g.sql} AS ${g.as}`);
  const combined = COMBINED[metric];
  if (!combined) {
    const total = onCustomers
      ? "COUNT(DISTINCT customer_id)"
      : `SUM(${(COLUMNS[metric] ?? "amount").replace(/\b(amount|order_id|status)\b/g, column)})`;
    const by = groups.length
      ? `\nGROUP BY\n${list(
          "  ",
          groups.map((g) => g.sql),
        )}`
      : "";
    return `SELECT\n${list("  ", [...named, `${total} AS ${metric}`])}\n${from}${join}${by}`;
  }
  const names = groups.map((g) => g.as);
  const inner = combined.of.map(
    (m) => `${(COLUMNS[m] ?? "").replace(/\b(amount|order_id|status)\b/g, column)} AS __${m}`,
  );
  const by = names.length ? `\n  GROUP BY\n${list("    ", names)}` : "";
  return [
    `SELECT\n${list("  ", [...names, `${combined.sql} AS ${metric}`])}`,
    "FROM (",
    `  SELECT\n${list("    ", [...names, ...combined.of.map((m) => `SUM(__${m}) AS ${m}`)])}`,
    "  FROM (",
    `    SELECT\n${list("      ", [...named, ...inner])}`,
    `${from}${join}`.replace(/^/gm, "    "),
    `  ) subq_3${by}`,
    ") subq_5",
  ].join("\n");
}

/** Production has a run to write SQL from; Staging has none yet; anything else builds branches. */
export function metricSqlPanel(
  metric: string,
  q: { env: string; grain: MetricPanelGrain; split?: string },
  rule: AgentRule,
): MetricPanelSql | null {
  const d = metricDetail(metric, q.env);
  if (!d) return null;
  const none = {
    sql: null,
    warehouse: null,
    definedIn: null,
    splits: [],
    alsoReads: [],
    unchecked: [],
    heldBack: null,
  };
  if (q.env === "staging")
    return {
      ...none,
      missing: {
        reason: "no_build",
        detail: "No finished run in Staging has stored its metric definitions yet.",
        elsewhere: [],
      },
    };
  if (q.env !== "prod")
    return {
      ...none,
      missing: {
        reason: "branches",
        detail: `${d.environment.name} builds branches, not the project's agreed metrics.`,
        elsewhere: ["Production", "Staging"],
      },
    };
  const splits = metric === "new_customers" ? [] : ORDER_SPLITS;
  if (q.split && !splits.some((s) => s.name === q.split))
    return {
      ...none,
      missing: {
        reason: "refused",
        detail: `"${q.split}" is not a dimension of ${metric}.`,
        elsewhere: [],
      },
    };
  const joined =
    q.split === "customer__first_order" ? metricDetail("new_customers", q.env)?.health : undefined;
  const held = (state: MetricHealthState | undefined) =>
    state !== undefined && isHeldBack(rule, state);
  return {
    sql: sqlOf(metric, q.grain, q.split),
    missing: null,
    warehouse: "Snowflake",
    definedIn: { id: "run_4812", number: 4812 },
    splits,
    alsoReads: joined && joined.state !== "healthy" ? [{ model: "customers", health: joined }] : [],
    unchecked: [],
    heldBack: held(d.health.state)
      ? { state: d.health.state, model: null }
      : joined && held(joined.state)
        ? { state: joined.state, model: "customers" }
        : null,
  };
}
