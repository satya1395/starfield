import { cn } from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { planQuery } from "@/lib/api/queries";

/**
 * Trial clock, compute minutes and the project allowance at the bottom of the sidebar. Opens
 * Billing. Renders nothing on a paid plan.
 */
export function TrialMeter({ workspace }: { workspace: string }) {
  const { data } = useQuery(planQuery(workspace));
  const navigate = useNavigate();
  if (!data?.trial) return null;
  const { trial, computeMinutes, projects } = data;
  const limit = computeMinutes.limit ?? 0;
  const pct = limit ? Math.min(100, Math.round((computeMinutes.used / limit) * 100)) : 0;
  const spent = limit > 0 && computeMinutes.used >= limit;
  return (
    <button
      type="button"
      onClick={() =>
        navigate({ to: "/w/$workspace/$section", params: { workspace, section: "billing" } })
      }
      className="mb-2 flex w-full flex-col gap-2 rounded-md border border-sidebar-border bg-sidebar-inset p-2.5 text-left transition-colors hover:border-border-strong"
    >
      <span className="flex items-center gap-2">
        <span
          className={cn(
            "rounded-pill px-1.5 text-xs leading-4 font-semibold",
            trial.expired ? "bg-err text-white" : "bg-sidebar-pill text-sidebar-pill-fg",
          )}
        >
          {trial.expired ? "Trial ended" : "Trial"}
        </span>
        <span className="flex-1 truncate text-sm text-sidebar-fg">
          {trial.expired
            ? `Ended ${trial.endsOn}`
            : `${trial.daysLeft} day${trial.daysLeft === 1 ? "" : "s"} left`}
        </span>
        <span className="text-sm text-sidebar-link">Plans</span>
      </span>
      <span className="flex flex-col gap-1">
        <span className="flex justify-between text-xs text-sidebar-muted">
          <span>{spent ? "Compute used up" : "Compute"}</span>
          <span className="font-mono text-sidebar-fg-strong">
            {computeMinutes.used} / {limit} min
          </span>
        </span>
        <span className="h-1 overflow-hidden rounded-pill bg-sidebar-border" aria-hidden>
          <span
            className={cn("block h-1", spent ? "bg-err" : "bg-accent")}
            style={{ width: `${pct}%` }}
          />
        </span>
      </span>
      <span className="flex justify-between text-xs text-sidebar-muted">
        <span>Projects</span>
        <span className="font-mono text-sidebar-fg-strong">
          {projects.used} / {projects.limit}
        </span>
      </span>
    </button>
  );
}
