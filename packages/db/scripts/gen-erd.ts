/**
 * Writes docs/generated/database.md from the Drizzle schema: a Mermaid ER diagram of every
 * table and foreign key, then one column table per table. Run through `pnpm docs:gen`; the
 * output is committed and `pnpm docs:check` fails when it no longer matches the schema.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTableName, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../src/schema";

const out = resolve(import.meta.dirname, "../../../docs/generated/database.md");

const tables = Object.values(schema)
  .filter((v): v is PgTable => is(v, PgTable))
  .map((t) => getTableConfig(t))
  .sort((a, b) => a.name.localeCompare(b.name));

const mermaidType = (sqlType: string) =>
  sqlType.replace(/\(.*\)/, "").replace(/[^a-zA-Z0-9_]/g, "_");

const lines: string[] = [
  "# Database schema",
  "",
  "_Generated from `packages/db/src/schema.ts` by `pnpm docs:gen`. Do not edit by hand._",
  "",
  `${tables.length} tables. Row-level security policies live in the migrations under \`packages/db/drizzle/\`, not here; see [docs/SECURITY.md](../SECURITY.md) and [code-map/auth-and-tenancy.md](../code-map/auth-and-tenancy.md).`,
  "",
  "## Relationships",
  "",
  "Keys only (primary keys and foreign-key columns); full columns are listed per table below. Almost every table references `workspaces` through `workspace_id` (the tenant key); those edges are left out so the rest of the shape is readable.",
  "",
  "```mermaid",
  "erDiagram",
];

for (const t of tables) {
  const fkCols = new Set(t.foreignKeys.flatMap((fk) => fk.reference().columns.map((c) => c.name)));
  const keyCols = t.columns.filter((c) => c.primary || fkCols.has(c.name));
  lines.push(`  ${t.name} {`);
  for (const c of keyCols) {
    const tag = c.primary ? " PK" : " FK";
    lines.push(`    ${mermaidType(c.getSQLType())} ${c.name}${tag}`);
  }
  lines.push("  }");
}
for (const t of tables) {
  for (const fk of t.foreignKeys) {
    const ref = fk.reference();
    const target = getTableName(ref.foreignTable);
    if (target === "workspaces" && ref.columns[0]?.name === "workspace_id") continue;
    const nullable = ref.columns.some((c) => !c.notNull);
    lines.push(
      `  ${target} ||--${nullable ? "o" : "|"}{ ${t.name} : ${ref.columns.map((c) => c.name).join("_")}`,
    );
  }
}
lines.push("```", "", "## Tables", "");

for (const t of tables) {
  lines.push(
    `### ${t.name}`,
    "",
    "| Column | Type | Null | Default | References |",
    "|---|---|---|---|---|",
  );
  const refs = new Map<string, string>();
  for (const fk of t.foreignKeys) {
    const ref = fk.reference();
    ref.columns.forEach((c, i) => {
      const onDelete =
        fk.onDelete && fk.onDelete !== "no action" ? ` (on delete ${fk.onDelete})` : "";
      refs.set(
        c.name,
        `${getTableName(ref.foreignTable)}.${ref.foreignColumns[i]?.name}${onDelete}`,
      );
    });
  }
  for (const c of t.columns) {
    const type = c.enumValues?.length
      ? `${c.getSQLType()}: ${c.enumValues.join(" / ")}`
      : c.getSQLType();
    const literal = ["string", "number", "boolean"].includes(typeof c.default)
      ? `\`${String(c.default)}\``
      : "yes";
    const def = c.primary ? "PK" : c.hasDefault ? literal : "";
    lines.push(
      `| ${c.name} | ${type} | ${c.notNull ? "" : "null"} | ${def} | ${refs.get(c.name) ?? ""} |`,
    );
  }
  const uniques = t.indexes.filter((i) => i.config.unique).map((i) => i.config.name);
  const pkComposite = t.primaryKeys.map((pk) => pk.columns.map((c) => c.name).join(", "));
  if (pkComposite.length) lines.push("", `Primary key: (${pkComposite.join("), (")})`);
  if (uniques.length) lines.push("", `Unique: ${uniques.join(", ")}`);
  lines.push("");
}

writeFileSync(out, `${lines.join("\n").trimEnd()}\n`);
console.log(`wrote ${out} (${tables.length} tables)`);
