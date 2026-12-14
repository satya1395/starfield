import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { kindOf, parseManifest } from "./manifest";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(resolve(__dirname, "__fixtures__", name), "utf8"));

describe("parseManifest", () => {
  const manifest = fixture("manifest.acme.json");
  const catalog = fixture("catalog.acme.json");
  const parsed = parseManifest(manifest, catalog);
  const node = (name: string) => {
    const n = parsed.nodes.find((x) => x.name === name);
    if (!n) throw new Error(`${name} missing`);
    return n;
  };

  it("keeps models, seeds and sources and drops tests", () => {
    expect(parsed.dbtVersion).toBe("1.9.11");
    expect(parsed.nodes.map((n) => n.name)).toEqual([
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
    expect(node("raw_orders").kind).toBe("seed");
    expect(node("raw_orders").materialization).toBe("seed");
    expect(node("stripe.payments").kind).toBe("source");
    expect(parsed.nodes.some((n) => n.uniqueId.startsWith("test."))).toBe(false);
  });

  it("reads the graph from depends_on and counts children", () => {
    expect(node("orders").upstream).toEqual([
      "model.acme_analytics.stg_orders",
      "model.acme_analytics.stg_payments",
    ]);
    expect(node("stg_payments").upstream).toContain("source.acme_analytics.stripe.payments");
    // stg_payments feeds orders and customers; stg_orders the same two.
    expect(node("stg_payments").downstream).toBe(2);
    expect(node("orders").downstream).toBe(0);
    expect(node("raw_orders").downstream).toBe(1);
  });

  it("carries header facts: path, folder, schema, tags, owner, description, SQL", () => {
    const orders = node("orders");
    expect(orders.path).toBe("models/marts/orders.sql");
    expect(orders.folder).toBe("marts");
    expect(orders.materialization).toBe("table");
    expect(orders.schema).toBe("prod");
    expect(orders.tags).toEqual(["nightly"]);
    expect(orders.owner).toBe("Analytics Engineering");
    expect(orders.description).toMatch(/One row per order/);
    expect(orders.rawSql).toContain("{{ ref('stg_orders') }}");
    expect(orders.compiledSql).toContain('"analytics"."prod"."stg_orders"');
    expect(node("stg_orders").folder).toBe("staging");
  });

  it("attaches tests to columns and uses catalog types", () => {
    const orders = node("orders");
    expect(orders.hasTests).toBe(true);
    const customerId = orders.columns.find((c) => c.name === "customer_id");
    expect(customerId?.tests).toEqual(["not_null", "relationships → customers"]);
    expect(customerId?.type).toBe("INTEGER");
    // In the warehouse, not in schema.yml: the catalog still surfaces it.
    const extra = orders.columns.find((c) => c.name === "is_first_order");
    expect(extra).toMatchObject({ type: "BOOLEAN", tests: [] });
    // No catalog entry: the manifest's declared type stands.
    expect(node("stg_orders").columns.find((c) => c.name === "status")?.type).toBe("varchar");
  });

  it("suggests tests for bare columns, even on a tested node", () => {
    // order_id is tested, so no key suggestion; status is bare and reads like an enum.
    expect(node("orders").suggestedTests).toEqual(["accepted_values(status)"]);
    // Seeds carry no columns in this manifest, so there is nothing to suggest.
    expect(node("raw_orders").hasTests).toBe(false);
    expect(node("raw_orders").suggestedTests).toEqual([]);
  });

  it("suggests key and enum tests from bare columns", () => {
    const bare = parseManifest({
      nodes: {
        "model.p.fct_payments": {
          name: "fct_payments",
          original_file_path: "models/marts/fct_payments.sql",
          config: { materialized: "incremental" },
          columns: {
            payment_id: { name: "payment_id" },
            status: { name: "status" },
            amount: { name: "amount" },
          },
          depends_on: { nodes: [] },
        },
      },
    });
    expect(bare.nodes[0]?.suggestedTests).toEqual([
      "unique(payment_id)",
      "not_null(payment_id)",
      "accepted_values(status)",
    ]);
  });

  it("tolerates dbt 1.10-style and partial manifests", () => {
    const parsedLoose = parseManifest({
      metadata: { dbt_version: "1.10.4" },
      nodes: {
        // raw_sql / compiled_sql (older keys), no attached_node on the test, junk entries.
        "model.p.a": { name: "a", path: "a.sql", raw_sql: "select 1", compiled_sql: "select 1" },
        "model.p.b": {
          name: "b",
          depends_on: { nodes: ["model.p.a", "macro.p.m", "model.p.gone"] },
        },
        "snapshot.p.snap": { name: "snap", config: { materialized: "snapshot" } },
        "test.p.not_null_b_id.1": {
          resource_type: "test",
          test_metadata: { name: "not_null", kwargs: { column_name: "id" } },
          depends_on: { nodes: ["model.p.b"] },
        },
        "analysis.p.x": { name: "x" },
        "model.p.broken": null,
      },
    });
    expect(parsedLoose.dbtVersion).toBe("1.10.4");
    const byName = new Map(parsedLoose.nodes.map((n) => [n.name, n]));
    expect(byName.get("a")?.rawSql).toBe("select 1");
    expect(byName.get("b")?.upstream).toEqual(["model.p.a"]);
    expect(byName.get("b")?.hasTests).toBe(true);
    expect(byName.get("snap")?.kind).toBe("snapshot");
    expect(byName.has("x")).toBe(false);
    expect(parseManifest(null).nodes).toEqual([]);
    expect(parseManifest("not json").nodes).toEqual([]);
  });

  it("classifies unique ids", () => {
    expect(kindOf("model.p.a")).toBe("model");
    expect(kindOf("seed.p.a")).toBe("seed");
    expect(kindOf("test.p.a")).toBeNull();
    expect(kindOf("")).toBeNull();
  });
});
