/**
 * Writes docs/generated/modules.md: how the workspace packages depend on each other, and inside
 * each TypeScript app or package which folders import which, plus the files most others lean on.
 * Imports are read with the TypeScript compiler's pre-processor (no type checking), so this runs
 * in a second and needs no extra dependency.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "../..");
const out = join(root, "docs/generated/modules.md");

/** Each unit: where its sources are, which alias maps to src, and how deep a "folder" node goes. */
const units = [
  { name: "apps/web", src: "apps/web/src", alias: "@/", depth: 2 },
  { name: "apps/api", src: "apps/api/src", depth: 1 },
  { name: "packages/ui", src: "packages/ui/src", depth: 2 },
];

const exts = [".ts", ".tsx", ".mjs", "/index.ts", "/index.tsx"];
const isSource = (p) =>
  /\.(ts|tsx|mjs)$/.test(p) && !/\.(test|stories)\.tsx?$/.test(p) && !p.endsWith(".gen.ts");

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith("cdk.out")) return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : isSource(p) ? [p] : [];
  });
}

function resolveImport(from, spec, srcDir, alias) {
  let base;
  if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else if (alias && spec.startsWith(alias)) base = join(srcDir, spec.slice(alias.length));
  else return undefined;
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const e of exts) {
    const candidate = base.replace(/\.js$/, "") + e;
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

const mermaidId = (s) => s.replace(/[^a-zA-Z0-9]/g, "_");
const lines = [
  "# Module map",
  "",
  "_Generated from import statements by `pnpm docs:gen`. Do not edit by hand. Tests, stories and generated files are left out._",
  "",
  "## Workspace packages",
  "",
  "An arrow means the package on the left depends on the one on the right (`workspace:*`).",
  "",
  "```mermaid",
  "flowchart LR",
];

// Only packages that are part of the repo: an untracked work-in-progress app is skipped.
const trackedManifests = new Set(
  execFileSync("git", ["ls-files", "*/package.json"], { cwd: root, encoding: "utf8" }).split("\n"),
);
const pkgDirs = ["apps", "packages", "infra"].flatMap((d) =>
  readdirSync(join(root, d))
    .map((n) => join(d, n))
    .filter((p) => trackedManifests.has(`${p}/package.json`)),
);
const pkgs = pkgDirs.map((dir) => ({
  dir,
  json: JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")),
}));
const byName = new Map(pkgs.map((p) => [p.json.name, p.dir]));
for (const p of pkgs) lines.push(`  ${mermaidId(p.dir)}["${p.dir}"]`);
for (const p of pkgs) {
  const deps = { ...p.json.dependencies, ...p.json.devDependencies };
  for (const [name, version] of Object.entries(deps).sort()) {
    if (
      String(version).startsWith("workspace:") &&
      byName.has(name) &&
      name !== "@starfield/config"
    ) {
      lines.push(`  ${mermaidId(p.dir)} --> ${mermaidId(byName.get(name))}`);
    }
  }
}
lines.push(
  "```",
  "",
  "`@starfield/config` (shared tsconfig, biome and vitest presets) is used by every package and left off the diagram.",
  "",
);

for (const unit of units) {
  const srcDir = join(root, unit.src);
  const files = (unit.dirs ?? ["."]).flatMap((d) => walk(join(srcDir, d)));
  const folderOf = (file) => {
    const parts = relative(srcDir, file).split("/");
    const folder = parts.slice(0, Math.min(unit.depth, parts.length - 1)).join("/");
    return folder || "(root)";
  };
  const edges = new Map();
  const fanIn = new Map();
  const external = new Map();
  for (const file of files) {
    const info = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
    const from = folderOf(file);
    for (const { fileName: spec } of info.importedFiles) {
      if (spec.startsWith("@starfield/")) {
        const key = `${from}|${spec.split("/").slice(0, 2).join("/")}`;
        external.set(key, (external.get(key) ?? 0) + 1);
        continue;
      }
      const target = resolveImport(file, spec, srcDir, unit.alias);
      if (!target || !target.startsWith(srcDir)) continue;
      const rel = relative(root, target);
      if (!fanIn.has(rel)) fanIn.set(rel, new Set());
      fanIn.get(rel).add(relative(root, file));
      const to = folderOf(target);
      if (to !== from) edges.set(`${from}|${to}`, (edges.get(`${from}|${to}`) ?? 0) + 1);
    }
  }
  const folders = [...new Set(files.map(folderOf))].sort();
  lines.push(
    `## ${unit.name}`,
    "",
    `${files.length} source files in ${folders.length} folders. An arrow means "imports from"; the label is how many import statements.`,
    "",
    "```mermaid",
    "flowchart LR",
  );
  for (const f of folders) lines.push(`  ${mermaidId(`${unit.name}_${f}`)}["${f}"]`);
  for (const [key, n] of [...edges].sort()) {
    const [a, b] = key.split("|");
    lines.push(`  ${mermaidId(`${unit.name}_${a}`)} -->|${n}| ${mermaidId(`${unit.name}_${b}`)}`);
  }
  lines.push("```", "");
  const shared = [...new Set([...external.keys()].map((k) => k.split("|")[1]))].sort();
  if (shared.length) {
    lines.push("Workspace packages imported, by folder:", "", "| Folder | Imports |", "|---|---|");
    for (const f of folders) {
      const used = shared.filter((s) => external.has(`${f}|${s}`)).map((s) => `\`${s}\``);
      if (used.length) lines.push(`| ${f} | ${used.join(", ")} |`);
    }
    lines.push("");
  }
  const hubs = [...fanIn]
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .slice(0, 12);
  lines.push(
    "Most depended-on files (change these carefully):",
    "",
    "| File | Imported by |",
    "|---|---|",
  );
  for (const [file, importers] of hubs)
    lines.push(
      `| [${file.slice(unit.name.length + 1)}](../../${file}) | ${importers.size} ${importers.size === 1 ? "file" : "files"} |`,
    );
  lines.push("");
}

// infra/cdk: the useful picture is which stack takes what from which, read from `buildApp`.
{
  const binFile = "infra/cdk/bin/starfield.ts";
  const text = readFileSync(join(root, binFile), "utf8");
  const body = text.slice(
    text.indexOf("export function buildApp"),
    text.indexOf("\n}\n", text.indexOf("export function buildApp")),
  );
  const decls = [...body.matchAll(/\n {2}const (\w+) =/g)].map((m) => ({
    name: m[1],
    at: m.index,
  }));
  const stacks = decls
    .map((d, i) => ({
      ...d,
      chunk: body.slice(d.at, decls[i + 1]?.at ?? body.indexOf("\n  return")),
    }))
    .map((d) => ({
      ...d,
      cls: /new (\w+Stack)\(/.exec(d.chunk)?.[1],
      line: text.slice(0, text.indexOf(body) + d.at + 1).split("\n").length,
    }))
    .filter((d) => d.cls);
  lines.push(
    "## infra/cdk stacks",
    "",
    `Read from \`buildApp\` in [${binFile}](../../${binFile}). An arrow means the stack on the left is built with something from the stack on the right, so deploying the right one can change the left one's inputs. Stack ids are \`starfield-<stage>-<name>\`; \`ecr\` and \`www\` are shared across stages.`,
    "",
    "```mermaid",
    "flowchart LR",
  );
  for (const st of stacks) lines.push(`  cdk_${st.name}["${st.name}: ${st.cls}"]`);
  for (const st of stacks) {
    for (const other of stacks) {
      if (
        other.name !== st.name &&
        new RegExp(`\\b${other.name}\\b`).test(
          st.chunk.slice(st.chunk.indexOf("=")).replace(/\/\/.*$/gm, ""),
        )
      ) {
        lines.push(`  cdk_${st.name} --> cdk_${other.name}`);
      }
    }
  }
  lines.push("```", "", "| Stack | Class | Declared |", "|---|---|---|");
  for (const st of stacks) {
    const file = `infra/cdk/lib/${st.cls
      .replace(/Stack$/, "")
      .replace(/([a-z])([A-Z])/g, "$1-$2")
      .toLowerCase()}-stack.ts`;
    const link = existsSync(join(root, file))
      ? `[${file.slice("infra/cdk/".length)}](../../${file})`
      : st.cls;
    lines.push(
      `| ${st.name} | ${link} | [bin/starfield.ts:${st.line}](../../${binFile}#L${st.line}) |`,
    );
  }
  lines.push("");
}

writeFileSync(out, `${lines.join("\n").trimEnd()}\n`);
console.log(`wrote ${out}`);
