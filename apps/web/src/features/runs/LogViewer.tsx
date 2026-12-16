import type { LogEntry, LogLine } from "@starfield/contracts";
import { cn, SearchInput, SegmentedControl, Spinner, Toolbar } from "@starfield/ui";
import { useEffect, useMemo, useRef, useState } from "react";

type Level = "all" | "ERROR" | "WARN";

/** Console for one step. The Steps card owns which step is shown; this owns how it is read. */
export function LogViewer({
  entries,
  streaming,
  flashFirstError,
  steps,
  step,
  onStep,
}: {
  entries: LogEntry[];
  streaming: boolean;
  /** Incremented by "Jump to first error" to reset filters and flash the first ERROR line. */
  flashFirstError: number;
  /** The run's steps for the toolbar's step picker (board: "Step · dbt test"). */
  steps?: { index: number; name: string; state: string }[];
  step?: number;
  onStep?: (n: number) => void;
}) {
  const [level, setLevel] = useState<Level>("all");
  const [query, setQuery] = useState("");
  const [timestamps, setTimestamps] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [raw, setRaw] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [flash, setFlash] = useState<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);

  // Flatten collapsed groups the user has opened.
  const lines = useMemo(() => {
    const out: (LogLine | { collapsed: number; at: number; lines: LogLine[] })[] = [];
    entries.forEach((e, i) => {
      if ("collapsed" in e) {
        if (expanded.has(i)) out.push(...e.lines);
        else out.push({ collapsed: e.collapsed, at: i, lines: e.lines });
      } else out.push(e);
    });
    return out;
  }, [entries, expanded]);

  const counts = useMemo(() => {
    const all = entries.flatMap((e) => ("collapsed" in e ? e.lines : [e]));
    return {
      all: all.length,
      ERROR: all.filter((l) => l.level === "ERROR").length,
      WARN: all.filter((l) => l.level === "WARN").length,
    };
  }, [entries]);

  const q = query.trim().toLowerCase();
  const visible = lines.filter((l) => {
    if ("collapsed" in l) return level === "all" && !q;
    if (level !== "all" && l.level !== level) return false;
    if (q && !l.msg.toLowerCase().includes(q)) return false;
    return true;
  });
  const matches = q ? visible.filter((l) => !("collapsed" in l)).length : 0;

  useEffect(() => {
    if (!flashFirstError) return;
    setLevel("all");
    setQuery("");
    const first = lines.find((l) => !("collapsed" in l) && l.level === "ERROR") as
      | LogLine
      | undefined;
    if (first) {
      setFlash(first.n);
      const t = setTimeout(() => setFlash(null), 1400);
      viewport.current
        ?.querySelector(`[data-line="${first.n}"]`)
        ?.scrollIntoView({ block: "center" });
      return () => clearTimeout(t);
    }
  }, [flashFirstError, lines]);

  // Follow the stream: scroll to the bottom whenever new lines arrive while streaming.
  const lineCount = entries.length;
  useEffect(() => {
    if (!streaming || !viewport.current || lineCount === 0) return;
    viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [streaming, lineCount]);

  const toggle = (label: string, on: boolean, set: (v: boolean) => void) => (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => set(!on)}
      className={cn(
        "h-7 rounded-sm border px-2 text-sm",
        on
          ? "border-accent bg-accent-subtle text-accent-fg"
          : "border-border bg-surface text-fg-muted hover:text-fg",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col">
      <Toolbar className="bg-surface-subtle">
        {steps && onStep ? (
          <label className="flex h-7 items-center gap-1.5 rounded-sm border border-border bg-surface pl-2 text-sm text-fg-muted">
            Step
            <select
              aria-label="Step"
              value={step}
              onChange={(e) => onStep(Number(e.target.value))}
              className="h-full rounded-r-sm bg-transparent pr-1.5 font-mono text-sm text-fg outline-none"
            >
              {steps.map((s) => (
                <option key={s.index} value={s.index}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <SegmentedControl
          aria-label="Log level (counts are log lines, not test outcomes)"
          value={level}
          onValueChange={(v) => setLevel(v as Level)}
          options={[
            { value: "all", label: "All", count: counts.all },
            {
              value: "ERROR",
              label: "Errors",
              count: counts.ERROR,
              countTone: counts.ERROR ? "err" : "neutral",
            },
            {
              value: "WARN",
              label: "Warnings",
              count: counts.WARN,
              countTone: counts.WARN ? "warn" : "neutral",
            },
          ]}
        />
        <SearchInput
          value={query}
          onValueChange={setQuery}
          placeholder="Find in logs"
          aria-label="Find in logs"
          className="w-[220px]"
          trailing={q ? `${matches} matches` : undefined}
        />
        <span className="flex-1" />
        {toggle("Timestamps", timestamps, setTimestamps)}
        {toggle("Wrap", wrap, setWrap)}
        {toggle("Raw", raw, setRaw)}
      </Toolbar>
      {raw ? (
        <pre className="max-h-[560px] min-h-[420px] overflow-auto bg-console px-4 py-3 font-mono text-sm leading-[19px] whitespace-pre-wrap text-console-fg">
          {entries
            .flatMap((e) => ("collapsed" in e ? e.lines : [e]))
            .map((l) => `${timestamps && l.t ? `${l.t} ` : ""}${l.level} ${l.msg}`)
            .join("\n")}
        </pre>
      ) : null}
      <div
        ref={viewport}
        hidden={raw}
        className="max-h-[560px] min-h-[420px] overflow-auto bg-console font-mono text-sm leading-[19px] text-console-fg"
      >
        {visible.length === 0 && !streaming ? (
          <p className="px-5 py-14 text-center text-console-muted">
            No log lines match this filter.
          </p>
        ) : (
          <ol className="py-2">
            {visible.map((l) =>
              "collapsed" in l ? (
                <li
                  key={`c${l.at}`}
                  className="my-1 flex items-center gap-3 px-4 text-xs text-console-muted"
                >
                  <span className="h-px flex-1 border-t border-dashed border-console-border" />
                  <button
                    type="button"
                    className="text-accent-fg hover:underline"
                    onClick={() => setExpanded((s) => new Set(s).add(l.at))}
                  >
                    {l.collapsed} lines collapsed · show
                  </button>
                  <span className="h-px flex-1 border-t border-dashed border-console-border" />
                </li>
              ) : (
                <li
                  key={l.n}
                  data-line={l.n}
                  className={cn(
                    "flex gap-3 px-4 hover:bg-console-line-hover",
                    l.hl && "bg-console-err",
                    flash === l.n && "bg-err/40 transition-colors duration-1000",
                    q && "bg-console-hit",
                  )}
                >
                  <span className="w-8 shrink-0 text-right text-console-gutter select-none">
                    {l.n}
                  </span>
                  {timestamps ? <span className="shrink-0 text-console-muted">{l.t}</span> : null}
                  <span
                    className={cn(
                      "w-11 shrink-0",
                      l.level === "ERROR"
                        ? "text-console-err-fg"
                        : l.level === "WARN"
                          ? "text-console-warn-fg"
                          : "text-console-muted",
                    )}
                  >
                    {l.level}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1",
                      wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre",
                      l.level === "INFO" ? "text-console-fg" : "text-console-fg-strong",
                    )}
                  >
                    {l.msg}
                  </span>
                </li>
              ),
            )}
            {streaming ? (
              <li className="flex items-center gap-2 px-4 py-1 text-console-muted">
                <Spinner size={10} /> streaming…
              </li>
            ) : null}
          </ol>
        )}
      </div>
    </div>
  );
}
