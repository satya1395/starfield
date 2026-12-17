/**
 * dbt `manifest.json` → the rows behind Lineage and Model detail.
 *
 * The manifest is the only thing that knows what a project actually contains: which nodes
 * exist, how they depend on each other, what each column means and which tests are attached.
 * Everything on those two screens is derived from here (plus `run_results` for outcomes), so
 * the screens can never show a model dbt does not have.
 *
 * Tolerant by design: dbt 1.9 and 1.10 differ in small ways (`raw_code`/`raw_sql`,
 * `compiled_code`/`compiled_sql`, `attached_node` on tests) and a field that is missing is
 * never fatal — an unparseable node is skipped, not an error.
 */

import { and, eq, notInArray, sql } from "drizzle-orm";

export type NodeKind = "model" | "seed" | "snapshot" | "source";

export interface ManifestColumn {
  name: string;
  type: string;
  description: string;
  tests: string[];
}

export interface ManifestNode {
  uniqueId: string;
  name: string;
  kind: NodeKind;
  /** Repo-relative path (`models/marts/orders.sql`, `seeds/raw_orders.csv`). */
  path: string;
  /** Folder inside the model/seed root (`marts`, `staging/stripe`), "" at the root. */
  folder: string;
  materialization: string;
  schema: string;
  /** dbt's `relation_name`: the full table name in the run's environment; "" when it has none. */
  table: string;
  description: string;
  owner: string;
  tags: string[];
  columns: ManifestColumn[];
  /** Parent `unique_id`s, restricted to nodes that are themselves in the graph. */
  upstream: string[];
  rawSql: string;
  compiledSql: string;
  hasTests: boolean;
  /** Number of nodes reachable downstream (direct children only — what the Tests screen counts). */
  downstream: number;
  suggestedTests: string[];
}

export interface ManifestTest {
  name: string;
  /** Name of the model, seed, snapshot or source it checks. */
  model: string;
  /** Repo-relative path of the file that declares it. */
  file: string;
  /** The SQL dbt ran for it; "" when the command that wrote the manifest did not compile it. */
  sql: string;
}

export interface ParsedManifest {
  /** dbt version the manifest was written by, when it says. */
  dbtVersion: string;
  generatedAt: string | null;
  nodes: ManifestNode[];
  tests: ManifestTest[];
}

type Json = Record<string, unknown>;

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const obj = (v: unknown): Json =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === "string");

/** `model.acme.orders` → `model`. Anything else is not a node we show. */
export function kindOf(uniqueId: string): NodeKind | null {
  const head = uniqueId.split(".")[0];
  return head === "model" || head === "seed" || head === "snapshot" || head === "source"
    ? head
    : null;
}

/** A source's display name keeps its source, so `stripe.payments` cannot collide with a model. */
function sourceName(node: Json, uniqueId: string): string {
  const source = str(node.source_name) || uniqueId.split(".")[2] || "";
  const name = str(node.name) || uniqueId.split(".")[3] || "";
  return source ? `${source}.${name}` : name;
}

/** `models/marts/orders.sql` → `marts`; the first segment is the model/seed root. */
function folderOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.slice(1, -1).join("/");
}

/**
 * Two or three tests worth adding, wherever a node has bare columns (tested or not). The rule is small and
 * explainable rather than clever: by dbt convention the first column is the key, so an
 * untested one ending in `_id` gets `unique` + `not_null`; a column that reads like an enum
 * gets `accepted_values`; otherwise the first untested column gets `not_null`. Shown as a
 * suggestion, never applied on the user's behalf.
 */
const ENUMISH = /^(status|state|kind|type|category|payment_method|method|channel|source)$/;
function suggestTests(columns: ManifestColumn[]): string[] {
  const bare = columns.filter((c) => c.tests.length === 0);
  if (bare.length === 0) return [];
  const out: string[] = [];
  const head = columns[0];
  const key = head && head.tests.length === 0 && head.name.endsWith("_id") ? head : undefined;
  if (key) out.push(`unique(${key.name})`, `not_null(${key.name})`);
  const enumish = bare.find((c) => ENUMISH.test(c.name));
  if (enumish) out.push(`accepted_values(${enumish.name})`);
  if (out.length === 0) {
    const first = bare[0];
    if (first) out.push(`not_null(${first.name})`);
  }
  return out.slice(0, 3);
}

/** Owner from `config.meta.owner`, `meta.owner`, or the `group` a node belongs to. */
function ownerOf(node: Json): string {
  const config = obj(node.config);
  return (
    str(obj(config.meta).owner) ||
    str(obj(node.meta).owner) ||
    str(node.group) ||
    str(obj(config.meta).team) ||
    ""
  );
}

/** The name a test presents by (`not_null`, `relationships`, `accepted_values`, or its own). */
function testLabel(node: Json): string {
  const meta = obj(node.test_metadata);
  const kind = str(meta.name);
  if (!kind) return str(node.name, "test");
  if (kind === "relationships") {
    const to = str(obj(meta.kwargs).to);
    const ref = /ref\(\s*['"]([^'"]+)['"]\s*\)/.exec(to)?.[1];
    return ref ? `relationships → ${ref}` : "relationships";
  }
  return kind;
}

/** The node a test is attached to: `attached_node` (dbt ≥ 1.5) or the first parent it depends on. */
function attachedNode(node: Json): string {
  const direct = str(node.attached_node);
  if (direct) return direct;
  const parents = strings(obj(node.depends_on).nodes);
  return parents.find((p) => kindOf(p) !== null) ?? "";
}

/**
 * Parses a manifest (and, when given, the catalog that goes with it) into one row per node.
 * `catalog.json` only ever adds warehouse truth on top: real column types and their order.
 */
export function parseManifest(manifestJson: unknown, catalogJson?: unknown): ParsedManifest {
  const manifest = obj(manifestJson);
  const metadata = obj(manifest.metadata);
  const rawNodes = obj(manifest.nodes);
  const rawSources = obj(manifest.sources);
  const catalogNodes = { ...obj(obj(catalogJson).nodes), ...obj(obj(catalogJson).sources) };

  // Which tests hit which node/column, so a column can show its tests without a second pass.
  const testsByNode = new Map<string, string[]>();
  const testsByColumn = new Map<string, string[]>();
  const testNodes = new Map<string, { target: string; node: Json }>();
  for (const [uniqueId, value] of Object.entries(rawNodes)) {
    if (!uniqueId.startsWith("test.")) continue;
    const node = obj(value);
    if (str(node.resource_type, "test") !== "test") continue;
    const target = attachedNode(node);
    if (!target) continue;
    const label = testLabel(node);
    const testName = str(node.name);
    if (testName) testNodes.set(testName, { target, node });
    testsByNode.set(target, [...(testsByNode.get(target) ?? []), label]);
    const column = str(node.column_name) || str(obj(obj(node.test_metadata).kwargs).column_name);
    if (column) {
      const key = `${target}\u0000${column}`;
      testsByColumn.set(key, [...(testsByColumn.get(key) ?? []), label]);
    }
  }

  const nodes: ManifestNode[] = [];
  const parse = (uniqueId: string, value: unknown): ManifestNode | null => {
    const kind = kindOf(uniqueId);
    if (!kind) return null;
    const node = obj(value);
    const path = str(node.original_file_path) || str(node.path);
    const config = obj(node.config);
    const catalogColumns = obj(obj(catalogNodes[uniqueId]).columns);
    const columns: ManifestColumn[] = Object.entries(obj(node.columns)).map(([key, raw]) => {
      const col = obj(raw);
      const name = str(col.name, key);
      return {
        name,
        type: str(obj(catalogColumns[name]).type) || str(col.data_type),
        description: str(col.description),
        tests: testsByColumn.get(`${uniqueId}\u0000${name}`) ?? [],
      };
    });
    // A column dbt has never been told about still exists in the warehouse; the catalog knows.
    for (const [key, raw] of Object.entries(catalogColumns)) {
      const col = obj(raw);
      const name = str(col.name, key);
      if (columns.some((c) => c.name === name)) continue;
      columns.push({
        name,
        type: str(col.type),
        description: str(col.comment),
        tests: testsByColumn.get(`${uniqueId}\u0000${name}`) ?? [],
      });
    }
    const name = kind === "source" ? sourceName(node, uniqueId) : str(node.name, uniqueId);
    return {
      uniqueId,
      name,
      kind,
      path,
      folder: folderOf(path),
      materialization:
        kind === "source"
          ? "source"
          : str(config.materialized) || (kind === "seed" ? "seed" : "view"),
      schema: str(node.schema),
      table: str(node.relation_name),
      description: str(node.description),
      owner: ownerOf(node),
      tags: [...new Set([...strings(node.tags), ...strings(config.tags)])],
      columns,
      upstream: strings(obj(node.depends_on).nodes).filter((p) => kindOf(p) !== null),
      rawSql: str(node.raw_code) || str(node.raw_sql),
      compiledSql: str(node.compiled_code) || str(node.compiled_sql),
      hasTests: (testsByNode.get(uniqueId) ?? []).length > 0,
      downstream: 0,
      suggestedTests: [],
    };
  };

  for (const [uniqueId, value] of Object.entries(rawNodes)) {
    const parsed = parse(uniqueId, value);
    if (parsed) nodes.push(parsed);
  }
  for (const [uniqueId, value] of Object.entries(rawSources)) {
    const parsed = parse(uniqueId, value);
    if (parsed) nodes.push(parsed);
  }

  // Edges only point at nodes that survived the parse, and each node counts its children.
  const known = new Set(nodes.map((n) => n.uniqueId));
  const childCount = new Map<string, number>();
  for (const n of nodes) {
    n.upstream = n.upstream.filter((p) => known.has(p) && p !== n.uniqueId);
    for (const p of n.upstream) childCount.set(p, (childCount.get(p) ?? 0) + 1);
  }
  for (const n of nodes) {
    n.downstream = childCount.get(n.uniqueId) ?? 0;
    n.suggestedTests = suggestTests(n.columns);
  }
  nodes.sort((a, b) => a.name.localeCompare(b.name));

  const nameOf = new Map(nodes.map((n) => [n.uniqueId, n.name]));
  const tests: ManifestTest[] = [];
  for (const [name, { target, node }] of testNodes) {
    const model = nameOf.get(target);
    if (model)
      tests.push({
        name,
        model,
        file: str(node.original_file_path),
        sql: str(node.compiled_code) || str(node.compiled_sql),
      });
  }

  return {
    dbtVersion: str(metadata.dbt_version),
    generatedAt: str(metadata.generated_at) || null,
    nodes,
    tests,
  };
}

// ---------------------------------------------------------------------------
// Ingestion
// ---------------------------------------------------------------------------

/**
 * Writes a parsed manifest into `models`, one row per node, inside the caller's tenant scope.
 *
 * A CI environment builds a branch, not the project, so its manifest never reaches here: it
 * would add and remove models that exist only in a pull request. Rows are *deleted* only for
 * an authoritative (production) run — the environment whose manifest is the project's shape.
 */
export async function ingestManifest(opts: {
  workspaceId: string;
  projectId: string;
  /** The environment whose run wrote the manifest: tables have another name in each. */
  environmentId: string;
  parsed: ParsedManifest;
  authoritative: boolean;
}): Promise<{ upserted: number; removed: number }> {
  const { getDb, schema } = await import("../db");
  const db = getDb();
  const now = new Date();
  // Models are stored by (project, name) for now, so two nodes with one name (versioned models,
  // or the same name in two packages) would make the insert touch one row twice and fail. Keep
  // the first per name and say which were left out; storing by unique ID is on the roadmap.
  const seen = new Set<string>();
  const rows = opts.parsed.nodes.filter((n) => {
    if (seen.has(n.name)) {
      console.warn(`[manifest] ${n.uniqueId} shares the name ${n.name} with another node; skipped`);
      return false;
    }
    seen.add(n.name);
    return true;
  });
  if (rows.length === 0) return { upserted: 0, removed: 0 };
  const excluded = (column: string) => sql.raw(`excluded."${column}"`);
  await db
    .insert(schema.models)
    .values(
      rows.map((n) => ({
        workspaceId: opts.workspaceId,
        projectId: opts.projectId,
        name: n.name,
        path: n.path,
        materialization: n.materialization,
        folder: n.folder,
        downstream: n.downstream,
        hasTests: n.hasTests,
        suggestedTests: n.suggestedTests,
        uniqueId: n.uniqueId,
        description: n.description,
        schema: n.schema,
        tables: n.table ? { [opts.environmentId]: n.table } : {},
        tags: n.tags,
        owner: n.owner,
        columns: n.columns,
        upstream: n.upstream,
        rawSql: n.rawSql,
        compiledSql: n.compiledSql,
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: [schema.models.projectId, schema.models.name],
      set: {
        path: excluded("path"),
        materialization: excluded("materialization"),
        folder: excluded("folder"),
        downstream: excluded("downstream"),
        hasTests: excluded("has_tests"),
        suggestedTests: excluded("suggested_tests"),
        uniqueId: excluded("unique_id"),
        description: excluded("description"),
        schema: excluded("schema"),
        tables: sql`${schema.models.tables} || excluded.tables`,
        tags: excluded("tags"),
        owner: excluded("owner"),
        columns: excluded("columns"),
        upstream: excluded("upstream"),
        rawSql: excluded("raw_sql"),
        compiledSql: excluded("compiled_sql"),
        updatedAt: now,
      },
    });
  let removed = 0;
  if (opts.authoritative) {
    const gone = await db
      .delete(schema.models)
      .where(
        and(
          eq(schema.models.projectId, opts.projectId),
          notInArray(
            schema.models.name,
            rows.map((n) => n.name),
          ),
        ),
      )
      .returning({ id: schema.models.id });
    removed = gone.length;
  }
  return { upserted: rows.length, removed };
}
