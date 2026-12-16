import type { HomeSummary } from "@starfield/contracts";
import { BarStrip, Button, cn, StatTile, StatusDot } from "@starfield/ui";
import { runStatus } from "@/lib/status";

const fmt = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

/** Result of the last finished runs, oldest first, newest at the right (board: inside Last run). */
export function RunStrip({ runs, go }: { runs: HomeSummary["strip"]; go: (to: string) => void }) {
  if (!runs.length) return null;
  const failed = runs.filter((r) => r.status === "failed").length;
  const warned = runs.filter((r) => r.status === "warning").length;
  return (
    <div className="mt-0.5 flex flex-col gap-1">
      <BarStrip
        label={`Last ${runs.length} runs`}
        items={runs.map((r) => ({
          status: runStatus[r.status],
          title: `${r.id.replace("run_", "#")} · ${r.status}`,
          onClick: () => go(`runs/${r.id}`),
        }))}
      />
      <div className="flex justify-between text-2xs text-fg-subtle">
        <span>Last {runs.length} runs</span>
        <span>
          {failed === 0 && warned === 0
            ? "no failures"
            : `${failed} failed · ${warned} warning${warned === 1 ? "" : "s"}`}
        </span>
      </div>
    </div>
  );
}

const link = (label: string, onClick: () => void) => (
  <Button
    variant="link"
    size="sm"
    className="text-fg-muted"
    onClick={(e) => {
      e.stopPropagation();
      onClick();
    }}
  >
    {label}
  </Button>
);

/** Tests, freshness and duration at a glance (board tiles). Each names where its number comes from. */
export function GlanceTiles({
  tiles,
  envName,
  production,
  go,
}: {
  tiles: HomeSummary["tiles"];
  envName: string;
  production: boolean;
  go: (to: string) => void;
}) {
  const only = production ? null : "Production only";
  const t = tiles.tests;
  const f = tiles.freshness;
  const d = tiles.duration;
  const delta =
    d?.priorMedianMs && d.priorMedianMs > 0
      ? Math.round(((d.medianMs - d.priorMedianMs) / d.priorMedianMs) * 100)
      : null;
  return (
    <>
      <StatTile
        label="Data tests"
        action={link("All tests", () => go("tests"))}
        value={
          only ?? (
            <>
              {t ? t.pass : "—"}
              {t ? <span className="font-normal text-fg-subtle">/{t.total}</span> : null}
            </>
          )
        }
        suffix={t && !only ? "passing" : undefined}
        sub={
          only
            ? "Tests are recorded by production runs."
            : `${envName} · latest result of each test, any job`
        }
        tone={t?.fail ? "err" : t?.warn ? "warn" : "default"}
        onClick={() => go("tests")}
      >
        {t && !only && t.total > 0 ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex h-1.5 gap-px overflow-hidden rounded-xs">
              <span className="bg-ok" style={{ flexGrow: t.pass }} />
              <span className="bg-warn" style={{ flexGrow: t.warn }} />
              <span className="bg-err" style={{ flexGrow: t.fail }} />
            </div>
            <div className="flex gap-3.5 text-xs text-fg-muted">
              <span className="flex items-center gap-1.5">
                <StatusDot status="err" /> {t.fail} failed
              </span>
              <span className="flex items-center gap-1.5">
                <StatusDot status="warn" /> {t.warn} warnings
              </span>
              <span className="flex items-center gap-1.5">
                <StatusDot status="ok" /> {t.pass} passed
              </span>
            </div>
          </div>
        ) : null}
      </StatTile>
      <StatTile
        label="Source freshness"
        action={link("All sources", () => go("sources"))}
        value={
          only ?? (
            <>
              {f ? f.fresh : "—"}
              {f ? <span className="font-normal text-fg-subtle">/{f.total}</span> : null}
            </>
          )
        }
        suffix={f && !only ? "sources fresh" : undefined}
        sub={
          only
            ? "Freshness is recorded by production runs."
            : f
              ? `${envName} · last freshness check, any job`
              : "No source freshness check has run yet"
        }
        tone={
          f?.rows.some((r) => r.state === "error")
            ? "err"
            : f?.rows.some((r) => r.state === "stale")
              ? "warn"
              : "default"
        }
        onClick={() => go("sources")}
      >
        {f && !only ? (
          <ul className="flex flex-col gap-0.5 text-xs">
            {f.rows.map((r) => (
              <li key={r.name} className="flex items-center gap-1.5">
                <StatusDot
                  status={r.state === "fresh" ? "ok" : r.state === "stale" ? "warn" : "err"}
                />
                <span className="flex-1 truncate font-mono">{r.name}</span>
                <span className="text-fg-subtle">{r.age}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </StatTile>
      <StatTile
        label="Run duration"
        action={
          d && !only ? (
            <span className="font-mono text-xs text-fg-subtle">{d.job} · 14d</span>
          ) : undefined
        }
        value={only ?? (d ? fmt(d.medianMs) : "—")}
        delta={
          d && !only && delta !== null
            ? {
                text: `${delta > 0 ? "+" : ""}${delta}%`,
                tone: delta > 5 ? "warn" : delta < -5 ? "ok" : "neutral",
              }
            : undefined
        }
        suffix={d && !only && delta !== null ? "vs prior 14d" : undefined}
        sub={
          only
            ? "Duration follows the production job."
            : d
              ? `${d.job} · the scheduled job in ${envName} · median of its runs`
              : "No finished runs of the scheduled job in the last 14 days"
        }
        onClick={() => go("runs")}
      >
        {d && !only && d.points.length > 1 ? <Sparkline points={d.points} /> : null}
        {d && !only ? (
          <span className="flex justify-between text-2xs text-fg-subtle">
            <span>{d.since ?? ""}</span>
            {d.slowest ? (
              <span>
                Slowest: <span className="font-mono">{d.slowest.name}</span> {fmt(d.slowest.ms)}
              </span>
            ) : null}
          </span>
        ) : null}
      </StatTile>
    </>
  );
}

function Sparkline({ points }: { points: number[] }) {
  const w = 240;
  const h = 40;
  const max = Math.max(...points);
  const min = Math.min(...points);
  const span = max - min || 1;
  const step = w / (points.length - 1);
  const d = points
    .map(
      (p, i) =>
        `${i === 0 ? "M" : "L"}${(i * step).toFixed(1)} ${(h - 4 - ((p - min) / span) * (h - 8)).toFixed(1)}`,
    )
    .join(" ");
  const last = points[points.length - 1] as number;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className={cn("h-10 w-full")}
      aria-hidden
    >
      <title>Run duration over the last runs</title>
      <path
        d={d}
        fill="none"
        className="stroke-fg"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={w} cy={h - 4 - ((last - min) / span) * (h - 8)} r={3} className="fill-fg" />
    </svg>
  );
}
