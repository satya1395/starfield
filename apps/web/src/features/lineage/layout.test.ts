import { mockLineageGraph } from "@starfield/fixtures";
import { describe, expect, it } from "vitest";
import { layoutGraph, NODE_W, neighbourhood } from "./layout";

describe("layoutGraph", () => {
  const layout = layoutGraph(mockLineageGraph);
  const at = (id: string) => layout.nodes.find((n) => n.id === id);

  it("puts each node in the column of its longest path from a root", () => {
    expect(at("raw_orders")?.depth).toBe(0);
    expect(at("stg_orders")?.depth).toBe(1);
    expect(at("orders")?.depth).toBe(2);
    expect(layout.columns.map((c) => `${c.label} · ${c.count}`)).toEqual([
      "Seeds · 3",
      "Staging · 3",
      "Marts · 2",
    ]);
  });

  it("draws every edge left to right", () => {
    expect(layout.edges).toHaveLength(mockLineageGraph.edges.length);
    for (const e of layout.edges) {
      const [from, to] = [at(e.from), at(e.to)];
      expect((from?.x ?? 0) + NODE_W).toBeLessThanOrEqual(to?.x ?? 0);
    }
  });

  it("drops edges that point at nodes it does not have", () => {
    const l = layoutGraph({
      nodes: mockLineageGraph.nodes.slice(0, 1),
      edges: [{ from: "raw_customers", to: "nowhere" }],
    });
    expect(l.edges).toEqual([]);
  });
});

describe("neighbourhood", () => {
  const edges = mockLineageGraph.edges;
  it("is everything for the whole project or no selection", () => {
    expect(neighbourhood(edges, "orders", "all")).toBeNull();
    expect(neighbourhood(edges, null, "upstream")).toBeNull();
  });
  it("walks ancestors for +model and descendants for model+", () => {
    expect([...(neighbourhood(edges, "orders", "upstream") ?? [])].sort()).toEqual([
      "orders",
      "raw_orders",
      "raw_payments",
      "stg_orders",
      "stg_payments",
    ]);
    expect([...(neighbourhood(edges, "stg_orders", "downstream") ?? [])].sort()).toEqual([
      "customers",
      "orders",
      "stg_orders",
    ]);
  });
});
