import type { LineageGraph, LineageNode } from "@starfield/contracts";

/**
 * Lays the DAG out in columns, client-side: the API sends facts, the browser decides where
 * the boxes go. A node's column is its longest path from a root, so an edge always points
 * right and seeds/sources start at the left, exactly as the graph reads on paper.
 */

export const NODE_W = 200;
export const NODE_H = 56;
const COL_GAP = 72;
const ROW_GAP = 34;
const PAD_X = 40;
const PAD_TOP = 56;

export interface PlacedNode extends LineageNode {
  x: number;
  y: number;
  depth: number;
}

export interface PlacedEdge {
  from: string;
  to: string;
  /** Cubic bezier from the parent's right edge to the child's left edge. */
  d: string;
}

export interface Layout {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  columns: { label: string; count: number; x: number }[];
  width: number;
  height: number;
}

/** Longest path from any root. Cycles cannot happen in a dbt DAG; a guard stops one anyway. */
function depths(nodes: LineageNode[], parents: Map<string, string[]>): Map<string, number> {
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const of = (id: string): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const up = parents.get(id) ?? [];
    const d = up.length === 0 ? 0 : Math.max(...up.map(of)) + 1;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  for (const n of nodes) of(n.id);
  return depth;
}

/**
 * What a column is called: "Seeds", "Sources", or the folder its models share. A column that
 * mixes kinds (sources beside seeds at the root) names each, most common first.
 */
function columnLabel(nodes: PlacedNode[]): string {
  const tally = new Map<string, number>();
  for (const n of nodes) {
    const key =
      n.kind === "seed"
        ? "seeds"
        : n.kind === "source"
          ? "sources"
          : n.kind === "snapshot"
            ? "snapshots"
            : (n.folder.split("/")[0] ?? "") || "models";
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  const names = [...tally.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const label = (names.length ? names : ["models"]).slice(0, 2).join(" & ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function layoutGraph(graph: Pick<LineageGraph, "nodes" | "edges">): Layout {
  const known = new Set(graph.nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => known.has(e.from) && known.has(e.to));
  const parents = new Map<string, string[]>();
  for (const e of edges) parents.set(e.to, [...(parents.get(e.to) ?? []), e.from]);
  const depth = depths(graph.nodes, parents);

  const columns = new Map<number, LineageNode[]>();
  for (const n of graph.nodes) {
    const d = depth.get(n.id) ?? 0;
    columns.set(d, [...(columns.get(d) ?? []), n]);
  }
  const order = [...columns.keys()].sort((a, b) => a - b);
  const tallest = Math.max(1, ...order.map((d) => columns.get(d)?.length ?? 0));

  const placed: PlacedNode[] = [];
  const columnMeta: Layout["columns"] = [];
  for (const [index, d] of order.entries()) {
    // Keep each column's parents near their children: sort by the mean row of the parents.
    const inColumn = (columns.get(d) ?? []).slice().sort((a, b) => {
      const mean = (n: LineageNode) => {
        const up = (parents.get(n.id) ?? [])
          .map((p) => placed.find((q) => q.id === p)?.y ?? 0)
          .filter((y) => y > 0);
        return up.length ? up.reduce((x, y) => x + y, 0) / up.length : Number.MAX_SAFE_INTEGER;
      };
      const diff = mean(a) - mean(b);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    const x = PAD_X + index * (NODE_W + COL_GAP);
    const span = inColumn.length * NODE_H + (inColumn.length - 1) * ROW_GAP;
    const top = PAD_TOP + (tallest * (NODE_H + ROW_GAP) - ROW_GAP - span) / 2;
    inColumn.forEach((n, row) => {
      const y = top + row * (NODE_H + ROW_GAP);
      placed.push({ ...n, x, y, depth: d });
    });
    columnMeta.push({
      label: columnLabel(placed.filter((n) => n.depth === d)),
      count: inColumn.length,
      x,
    });
  }

  const at = new Map(placed.map((n) => [n.id, n]));
  const drawn: PlacedEdge[] = [];
  for (const e of edges) {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (!a || !b) continue;
    const x1 = a.x + NODE_W;
    const y1 = a.y + NODE_H / 2;
    const x2 = b.x;
    const y2 = b.y + NODE_H / 2;
    const mx = (x1 + x2) / 2;
    drawn.push({ ...e, d: `M${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}` });
  }

  const width =
    PAD_X * 2 + Math.max(1, order.length) * NODE_W + Math.max(0, order.length - 1) * COL_GAP;
  const height = PAD_TOP + tallest * (NODE_H + ROW_GAP) + 24;
  return { nodes: placed, edges: drawn, columns: columnMeta, width, height };
}

/**
 * `+model` (ancestors), `model+` (descendants) or the whole project. Returns the ids to keep;
 * everything else is dimmed rather than removed, so the shape of the project stays visible.
 */
export function neighbourhood(
  edges: { from: string; to: string }[],
  selected: string | null,
  scope: "all" | "upstream" | "downstream",
): Set<string> | null {
  if (scope === "all" || !selected) return null;
  const step = new Map<string, string[]>();
  for (const e of edges) {
    const [key, value] = scope === "upstream" ? [e.to, e.from] : [e.from, e.to];
    step.set(key, [...(step.get(key) ?? []), value]);
  }
  const keep = new Set<string>([selected]);
  const queue = [selected];
  while (queue.length) {
    const id = queue.shift();
    if (id === undefined) break;
    for (const next of step.get(id) ?? [])
      if (!keep.has(next)) {
        keep.add(next);
        queue.push(next);
      }
  }
  return keep;
}
