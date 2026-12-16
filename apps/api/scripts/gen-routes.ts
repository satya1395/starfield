/**
 * Writes docs/generated/api-routes.md: every HTTP route the API serves, grouped by source file,
 * with a link to its declaration and the @starfield/contracts schemas its handler parses.
 *
 * The route list comes from the running app (`createApp().routes`), so it cannot miss a route;
 * the file, line and contracts come from scanning the route files. A route found at runtime
 * but not in the scan is listed under "Unlocated" instead of being dropped.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createApp } from "../src/app";

const root = resolve(import.meta.dirname, "../../..");
const src = resolve(import.meta.dirname, "../src");
const out = resolve(root, "docs/generated/api-routes.md");

interface Declared {
  method: string;
  path: string;
  file: string;
  line: number;
  contracts: string[];
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return p.endsWith(".ts") && !p.endsWith(".test.ts") ? [p] : [];
  });
}

// Two call shapes declare a route: the plain Hono `.get("/api/x", ...)` and
// `defineRoute("get", "/api/x", { ... })` (see lib/openapi.ts) used with `.openapi(...)`.
const decl =
  /(?:\.(get|post|put|patch|delete)\(\s*"(\/api[^"]*)"|defineRoute\(\s*"(get|post|put|patch|delete)"\s*,\s*"(\/api[^"]*)")/g;
const contractUse = /\b([A-Z][A-Za-z0-9]+)\.(?:parse|safeParse)\(/g;

const declared: Declared[] = [];
for (const file of walk(src)) {
  const text = readFileSync(file, "utf8");
  const matches = [...text.matchAll(decl)];
  matches.forEach((m, i) => {
    const start = m.index ?? 0;
    const end = matches[i + 1]?.index ?? text.length;
    const body = text.slice(start, end);
    const contracts = [...new Set([...body.matchAll(contractUse)].map((c) => c[1] as string))];
    declared.push({
      method: (m[1] ?? m[3])?.toUpperCase() as string,
      path: (m[2] ?? m[4]) as string,
      file: relative(root, file),
      line: text.slice(0, start).split("\n").length,
      contracts: contracts.filter((c) => c !== "JSON" && c !== "Number"),
    });
  });
}

const served = createApp()
  .routes.filter((r) => r.method !== "ALL")
  .map((r) => ({ method: r.method, path: r.path }));
const seen = new Set<string>();
const unique = served.filter((r) => {
  const key = `${r.method} ${r.path}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});

const byFile = new Map<string, Declared[]>();
const unlocated: { method: string; path: string }[] = [];
for (const r of unique) {
  const d = declared.find((x) => x.method === r.method && x.path === r.path);
  if (!d) {
    unlocated.push(r);
    continue;
  }
  byFile.set(d.file, [...(byFile.get(d.file) ?? []), d]);
}

const lines = [
  "# API routes",
  "",
  "_Generated from the running Hono app and the route files by `pnpm docs:gen`. Do not edit by hand._",
  "",
  `${unique.length} routes. Everything is under \`/api\` on the web app's origin. "Contracts" are the \`@starfield/contracts\` schemas the handler calls \`.parse\` on: request bodies and queries on the way in, read models on the way out. Who may call what: [code-map/auth-and-tenancy.md](../code-map/auth-and-tenancy.md).`,
  "",
];
for (const [file, routes] of [...byFile].sort(([a], [b]) => a.localeCompare(b))) {
  lines.push(
    `## [${file.replace("apps/api/src/", "")}](../../${file})`,
    "",
    "| Method | Path | Contracts |",
    "|---|---|---|",
  );
  for (const r of routes.sort((a, b) => a.line - b.line)) {
    const contracts = r.contracts.map((c) => `\`${c}\``).join(", ");
    lines.push(`| ${r.method} | [\`${r.path}\`](../../${r.file}#L${r.line}) | ${contracts} |`);
  }
  lines.push("");
}
if (unlocated.length) {
  lines.push(
    "## Unlocated",
    "",
    "Served by the app but not declared as a literal path the scan recognises.",
    "",
  );
  for (const r of unlocated) lines.push(`- ${r.method} \`${r.path}\``);
  lines.push("");
}

writeFileSync(out, `${lines.join("\n").trimEnd()}\n`);
console.log(`wrote ${out} (${unique.length} routes, ${unlocated.length} unlocated)`);
