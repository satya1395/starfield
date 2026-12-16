import type { HomeSummary } from "@starfield/contracts";
import { StatTile, StatusDot } from "@starfield/ui";
import type { ReactNode } from "react";
import { runLabel, runStatus } from "@/lib/status";

/**
 * The last run, its result and how to open it; the run strip renders inside it. The tile itself
 * is not a button: the strip's cells are, and buttons cannot nest. The run id opens the run.
 */
export function LastRunTile({
  lastRun,
  go,
  children,
}: {
  lastRun: HomeSummary["lastRun"];
  go: (to: string) => void;
  children?: ReactNode;
}) {
  const tone =
    lastRun?.status === "failed" ? "err" : lastRun?.status === "warning" ? "warn" : "default";
  return (
    <StatTile
      label="Last run"
      action={
        lastRun ? (
          <button
            type="button"
            className="font-mono text-xs text-fg-subtle hover:text-fg hover:underline"
            title="Open run"
            onClick={() => go(`runs/${lastRun.id}`)}
          >
            {lastRun.id.replace("run_", "#")}
          </button>
        ) : undefined
      }
      value={
        lastRun ? (
          <span className="inline-flex items-center gap-2">
            <StatusDot status={runStatus[lastRun.status]} className="size-2.5" />
            {runLabel[lastRun.status]}
          </span>
        ) : (
          "No runs"
        )
      }
      suffix={lastRun ? lastRun.when : undefined}
      sub={
        lastRun
          ? `${lastRun.job} · ${lastRun.result}${lastRun.duration ? ` · ${lastRun.duration}` : ""}`
          : "Trigger a job to see results here"
      }
      tone={tone}
    >
      {children}
    </StatTile>
  );
}
