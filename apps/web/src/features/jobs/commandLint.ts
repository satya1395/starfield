const verbs = [
  "run",
  "build",
  "test",
  "seed",
  "snapshot",
  "source",
  "docs",
  "compile",
  "run-operation",
  "deps",
  "clean",
  "parse",
];
const selectorSizes: Record<string, number> = {
  "+orders": 23,
  "orders+": 7,
  "tag:nightly": 41,
  "tag:finance": 18,
  "state:modified+": 9,
  marts: 36,
  "+fct_orders": 12,
};

export interface CommandHint {
  tone: "err" | "warn" | "neutral";
  text: string;
}

export function selectorSize(sel: string): number {
  return selectorSizes[sel] ?? 142;
}

/** Same rules as the canvas: dbt verb, ordering, selector size, full refresh. */
export function commandHint(cmd: string, index: number, all: string[]): CommandHint | null {
  const c = cmd.trim();
  if (!c) return null;
  const m = /^dbt\s+([a-z-]+)/.exec(c);
  if (!m) return { tone: "err", text: "Commands must start with dbt" };
  const verb = m[1] ?? "";
  if (!verbs.includes(verb)) return { tone: "err", text: `Unknown dbt command "${verb}"` };
  if (verb === "test" && !all.slice(0, index).some((p) => /^dbt\s+(run|build)\b/.test(p.trim()))) {
    return { tone: "warn", text: "Runs before any models are built in this job" };
  }
  const sel = /(?:--select|-s)\s+(\S+)/.exec(c);
  if (sel?.[1])
    return { tone: "neutral", text: `${sel[1]} resolves to ~${selectorSize(sel[1])} models` };
  if (c.includes("--full-refresh"))
    return { tone: "neutral", text: "Rebuilds incremental models from scratch" };
  return null;
}

/** Rewrites the first run/build step with the quick-override selectors. */
export function applyQuickOverrides(
  commands: string[],
  select: string,
  exclude: string,
  fullRefresh: boolean,
): string[] {
  const i = commands.findIndex((c) => /^dbt\s+(run|build)\b/.test(c.trim()));
  if (i < 0) return commands;
  let base = (commands[i] ?? "")
    .replace(/\s+(--select|-s)\s+\S+/g, "")
    .replace(/\s+--exclude\s+\S+/g, "")
    .replace(/\s+--full-refresh/g, "")
    .trim();
  if (select.trim()) base += ` --select ${select.trim()}`;
  if (exclude.trim()) base += ` --exclude ${exclude.trim()}`;
  if (fullRefresh) base += " --full-refresh";
  return commands.map((c, j) => (j === i ? base : c));
}

export function parseQuickOverrides(commands: string[]) {
  const first = commands.find((c) => /^dbt\s+(run|build)\b/.test(c.trim())) ?? "";
  return {
    select: /(?:--select|-s)\s+(\S+)/.exec(first)?.[1] ?? "",
    exclude: /--exclude\s+(\S+)/.exec(first)?.[1] ?? "",
    fullRefresh: first.includes("--full-refresh"),
  };
}
