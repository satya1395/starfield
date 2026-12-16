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

export interface CommandHint {
  tone: "err" | "warn" | "neutral";
  text: string;
}

/** What is wrong or surprising about one command: the dbt verb, its place in the job, full refresh. */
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
  if (c.includes("--full-refresh"))
    return { tone: "neutral", text: "Rebuilds incremental models from scratch" };
  return null;
}

const firstBuild = (commands: string[]) =>
  commands.findIndex((c) => /^dbt\s+(run|build)\b/.test(c.trim()));

/** Splits on spaces and keeps a quoted argument, quotes included, in one piece. */
const words = (s: string): string[] => s.match(/(?:"[^"]*"|'[^']*'|\S)+/g) ?? [];
const isFlag = (word: string) => word.startsWith("-");

/**
 * Takes the quick-override flags out of one command. Like dbt, `--select` and `--exclude` own every
 * word up to the next flag: `--select +orders tag:nightly --threads 4` selects two things.
 */
function splitCommand(command: string) {
  const rest: string[] = [];
  const select: string[] = [];
  const exclude: string[] = [];
  let fullRefresh = false;
  let into = rest;
  for (const word of words(command)) {
    if (!isFlag(word)) {
      into.push(word);
      continue;
    }
    into = rest;
    const [, flag = word, value] = /^(--[a-z-]+)=(.*)$/.exec(word) ?? [];
    if (flag === "--full-refresh" || flag === "-f") fullRefresh = true;
    else if (["--select", "-s", "--models", "-m"].includes(flag)) into = select;
    else if (flag === "--exclude") into = exclude;
    else rest.push(word);
    if (value && into !== rest) into.push(value);
  }
  return { rest, select, exclude, fullRefresh };
}

/** Rewrites the first run/build step with the quick-override selectors. */
export function applyQuickOverrides(
  commands: string[],
  select: string,
  exclude: string,
  fullRefresh: boolean,
): string[] {
  const i = firstBuild(commands);
  if (i < 0) return commands;
  const out = splitCommand(commands[i] ?? "").rest;
  // No selector starts with a dash; one typed here would become a flag of its own.
  const values = (typed: string) => words(typed).filter((w) => !isFlag(w));
  if (values(select).length) out.push("--select", ...values(select));
  if (values(exclude).length) out.push("--exclude", ...values(exclude));
  if (fullRefresh) out.push("--full-refresh");
  return commands.map((c, j) => (j === i ? out.join(" ") : c));
}

export function parseQuickOverrides(commands: string[]) {
  const { select, exclude, fullRefresh } = splitCommand(commands[firstBuild(commands)] ?? "");
  return { select: select.join(" "), exclude: exclude.join(" "), fullRefresh };
}
