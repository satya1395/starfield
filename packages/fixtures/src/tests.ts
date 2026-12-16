import type { CompiledSql, FailingRows } from "@starfield/contracts";

/**
 * Test-level detail views shared by Run detail, Tests and Issues. Sample data for the console's
 * mock mode and the seed; the API never serves these as a project's own.
 */

const rowsFixtures: Record<string, FailingRows> = {
  not_null_orders_customer_id: {
    test: "not_null_orders_customer_id",
    query: "select * from analytics.orders where customer_id is null",
    columns: ["order_id", "customer_id", "order_date", "status", "amount"],
    rows: [
      ["ord_88213", null, "2026-09-03", "placed", "129.00"],
      ["ord_88231", null, "2026-09-03", "placed", "48.50"],
      ["ord_88240", null, "2026-09-03", "shipped", "310.00"],
      ["ord_88259", null, "2026-09-04", "placed", "19.99"],
      ["ord_88262", null, "2026-09-04", "placed", "75.00"],
    ],
    total: 214,
    unavailable: null,
  },
  unique_stg_payments_payment_id: {
    test: "unique_stg_payments_payment_id",
    query: "select payment_id, count(*) from stg_payments group by 1 having count(*) > 1",
    columns: ["payment_id", "n"],
    rows: [
      ["pay_3KzT1a", "2"],
      ["pay_3L0bQx", "2"],
      ["pay_3L1cRy", "3"],
    ],
    total: 3,
    unavailable: null,
  },
};

export function failingRows(test: string, model = "model", total = 5): FailingRows {
  const fixed = rowsFixtures[test];
  if (fixed) return fixed;
  const n = Math.min(total, 5);
  return {
    test,
    query: `select * from analytics.${model} where not (${test})`,
    columns: ["id", "column", "value"],
    rows: Array.from({ length: n }, (_, i) => [`row_${1001 + i}`, model, null]),
    total,
    unavailable: null,
  };
}

const testFiles: Record<string, string> = {
  not_null_orders_customer_id: "models/marts/orders.yml",
  unique_stg_payments_payment_id: "models/staging/stripe/stg_stripe.yml",
  relationships_orders_customer_id__customers: "models/marts/orders.yml",
  accepted_values_payments_status: "models/staging/stripe/stg_stripe.yml",
  dbt_expectations_expect_row_count_orders_daily: "models/marts/orders_daily.yml",
  not_null_customers_email: "models/marts/dim_customers.yml",
  accepted_values_orders_status: "models/marts/orders.yml",
  unique_dim_customers_customer_id: "models/marts/dim_customers.yml",
  not_null_fct_orders_amount: "models/marts/fct_orders.yml",
  unique_fct_payments_payment_id: "models/marts/finance/fct_payments.yml",
  relationships_fct_orders_customer_id__dim_customers: "models/marts/fct_orders.yml",
  dbt_utils_expression_is_true_fct_orders: "models/marts/fct_orders.yml",
  not_null_dim_dates_date_day: "models/marts/dim_dates.yml",
  unique_stg_orders_order_id: "models/staging/shopify/stg_shopify.yml",
  accepted_values_stg_orders_channel: "models/staging/shopify/stg_shopify.yml",
  source_freshness_stripe_payments: "models/sources/stripe.yml",
};
export const testFile = (test: string) => testFiles[test] ?? "models/marts/schema.yml";

export function compiledSql(test: string, model: string): CompiledSql {
  const type = ["not_null", "unique", "relationships", "accepted_values"].find((t) =>
    test.startsWith(t),
  );
  const col = type ? test.replace(`${type}_${model}_`, "").split("__")[0] : "id";
  const file = testFile(test).replace(/\.yml$/, "");
  const path = `target/compiled/acme_analytics/${file}/${test}.sql`;
  const table = `ACME_PROD.ANALYTICS.${model}`;
  const sql =
    type === "not_null"
      ? `select ${col}\nfrom ${table}\nwhere ${col} is null`
      : type === "unique"
        ? `select ${col} as unique_field, count(*) as n_records\nfrom ${table}\nwhere ${col} is not null\ngroup by ${col}\nhaving count(*) > 1`
        : type === "relationships"
          ? `with child as (select customer_id as from_field from ${table} where customer_id is not null),\nparent as (select customer_id as to_field from ACME_PROD.ANALYTICS.dim_customers)\nselect from_field from child\nleft join parent on child.from_field = parent.to_field\nwhere parent.to_field is null`
          : type === "accepted_values"
            ? `with all_values as (select status as value_field, count(*) as n_records from ${table} group by status)\nselect * from all_values\nwhere value_field not in ('succeeded','pending','failed','refunded')`
            : `-- ${test}\nselect *\nfrom ${table}\nwhere not (${test.replace(/_/g, " ")})`;
  return { test, path, sql, unavailable: null };
}
