/**
 * `pnpm docs:check`: keeps the code docs honest.
 *
 * 1. Regenerates docs/generated/ and fails if the committed copy differs (run `pnpm docs:gen`).
 * 2. Checks every relative link in docs/code-map/, docs/generated/ and the CLAUDE.md files:
 *    the target must exist and a `#L<n>` anchor must be inside the file (fails otherwise).
 * 3. For links written as [`symbol`](file#L<n>), checks the symbol is still on that line. When it
 *    moved, `--fix` rewrites the anchor to the nearest line that has it; without `--fix` it warns.
 *
 * `--no-gen` skips step 1 (useful while editing a map).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const args = new Set(process.argv.slice(2));
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
let errors = 0;
let warnings = 0;
const error = (msg) => {
  errors++;
  console.error(`error  ${msg}`);
};
const warn = (msg) => {
  warnings++;
  console.warn(`warn   ${msg}`);
};

if (!args.has("--no-gen")) {
  execFileSync("node", ["scripts/docs/gen.mjs"], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
  // Compared with the index, so freshly staged output passes and CI (a clean checkout) is strict.
  const dirty = [
    git("diff", "--name-only", "--", "docs/generated"),
    git("ls-files", "--others", "--exclude-standard", "--", "docs/generated"),
  ]
    .join("")
    .trim();
  if (dirty)
    error(
      `docs/generated is out of date with the code; run \`pnpm docs:gen\` and commit:\n${dirty}`,
    );
}

const mdIn = (dir) =>
  existsSync(join(root, dir))
    ? readdirSync(join(root, dir))
        .filter((f) => f.endsWith(".md"))
        .map((f) => join(dir, f))
    : [];
const claudeFiles = git(
  "ls-files",
  "--cached",
  "--others",
  "--exclude-standard",
  "*CLAUDE.md",
  "CLAUDE.md",
)
  .split("\n")
  .filter(Boolean);
const docs = [...new Set([...mdIn("docs/code-map"), ...mdIn("docs/generated"), ...claudeFiles])];

const link = /\[([^\]]*)\]\(([^)\s]+)\)/g;
const lineCache = new Map();
const linesOf = (abs) => {
  if (!lineCache.has(abs)) lineCache.set(abs, readFileSync(abs, "utf8").split("\n"));
  return lineCache.get(abs);
};

for (const doc of docs) {
  const docAbs = join(root, doc);
  let text = readFileSync(docAbs, "utf8");
  let changed = false;
  text = text.replace(link, (whole, label, href) => {
    if (/^[a-z]+:/i.test(href) || href.startsWith("#")) return whole;
    const [path, anchor] = href.split("#");
    const abs = resolve(dirname(docAbs), decodeURIComponent(path));
    if (!existsSync(abs)) {
      error(`${doc}: link to missing file ${href}`);
      return whole;
    }
    if (statSync(abs).isDirectory()) return whole;
    const m = /^L(\d+)$/.exec(anchor ?? "");
    if (!m) return whole;
    const lines = linesOf(abs);
    const n = Number(m[1]);
    if (n < 1 || n > lines.length) {
      error(`${doc}: ${href} points past the end of the file (${lines.length} lines)`);
      return whole;
    }
    // Only labels that name something in the file are checked; a label that is a path or file
    // name (`schema.ts`, `apps/api/Dockerfile`) just says which file. `Class.method` checks `method`.
    const raw = /^`([^`\s]+?)(?:\(\))?`$/.exec(label)?.[1];
    if (!raw || raw.includes("/") || /\.(ts|tsx|mjs|js|py|sql|ya?ml|json|md|toml)$/.test(raw))
      return whole;
    if (raw === path.split("/").pop()) return whole;
    const symbol = /^[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*$/.test(raw) ? raw.split(".").pop() : raw;
    const near = (i) => lines.slice(Math.max(0, i - 2), i + 1).some((l) => l.includes(symbol));
    if (near(n)) return whole;
    const hits = lines.flatMap((l, i) => (l.includes(symbol) ? [i + 1] : []));
    if (!hits.length) {
      error(`${doc}: \`${symbol}\` no longer appears in ${path}`);
      return whole;
    }
    // Prefer a line that defines the symbol over one that merely uses it, then the nearest.
    const esc = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const defines = new RegExp(
      `(function|class|const|let|var|def|interface|type|enum)\\s+${esc}\\b|^\\s*(export\\s+)?${esc}\\s*[:=(]`,
    );
    const defs = hits.filter((h) => defines.test(lines[h - 1]));
    const pool = defs.length ? defs : hits;
    const best = pool.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
    if (args.has("--fix")) {
      changed = true;
      return whole.replace(`#L${n})`, `#L${best})`);
    }
    warn(`${doc}: \`${symbol}\` moved from line ${n} to ${best} in ${path} (run with --fix)`);
    return whole;
  });
  if (changed) {
    writeFileSync(docAbs, text);
    console.log(`fixed  ${doc}: line anchors updated`);
  }
}

console.log(`\ndocs:check — ${docs.length} files, ${errors} error(s), ${warnings} warning(s)`);
process.exit(errors ? 1 : 0);
