import { TRIAL_LIMITS } from "@starfield/contracts";
import { Card, PageHeader, StatTile } from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { billingQuery } from "@/lib/api/queries";

/**
 * The plan, what has been used against it, seats, projects and runs — everything the database
 * can answer. Credits, invoices, payment methods and budgets return when a billing provider
 * exists; until then this screen shows nothing it cannot prove. Seats are owned here and read
 * by Members & access.
 */
export function WorkspaceBillingPage({ workspace }: { workspace: string }) {
  const { data } = useSuspenseQuery(billingQuery(workspace));
  const { usage } = data;
  const free = data.seats.total - data.seats.used;
  const compute = usage.computeMinutes;
  const computeLeft = compute.limit === null ? null : Math.max(0, compute.limit - compute.used);
  const trial = usage.trial;
  return (
    <>
      <PageHeader
        title="Billing & usage"
        meta={
          <span className="text-fg-subtle">
            {trial
              ? trial.expired
                ? `Trial ended ${trial.endsOn}`
                : `Trial · ${trial.daysLeft} day${trial.daysLeft === 1 ? "" : "s"} left · ends ${trial.endsOn}`
              : data.plan}{" "}
            · {data.seats.used} of {data.seats.total} seats used
          </span>
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={trial ? "Compute minutes · trial" : "Compute minutes · 30d"}
          value={compute.used}
          suffix={compute.limit === null ? undefined : `/ ${compute.limit}`}
          sub={
            computeLeft === null
              ? "finished runs, rounded up per run"
              : computeLeft === 0
                ? "used up · new runs are paused"
                : `${computeLeft} left`
          }
          tone={
            computeLeft === 0
              ? "err"
              : computeLeft !== null && computeLeft <= 10
                ? "warn"
                : "default"
          }
        />
        <StatTile
          label="Projects"
          value={usage.projects.used}
          suffix={usage.projects.limit === null ? undefined : `/ ${usage.projects.limit}`}
          sub="the sample project does not count"
        />
        <StatTile
          label="Repositories"
          value={usage.repositories.used}
          suffix={usage.repositories.limit === null ? undefined : `/ ${usage.repositories.limit}`}
          sub="backing a project"
        />
        <StatTile
          label="Seats"
          value={data.seats.used}
          suffix={`/ ${data.seats.total}`}
          sub={free > 0 ? `${free} free · viewers are free` : "no seats left"}
          tone={free <= 0 ? "err" : free <= 2 ? "warn" : "default"}
        />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Runs · 30d" value={data.runs30d} sub="started in the last 30 days" />
      </div>
      <Card title="How usage is counted">
        <div className="flex flex-col gap-2 px-4 py-3 text-sm text-fg-muted">
          <p>
            Compute minutes are the time runner tasks spend on your runs: each finished run's
            duration, rounded up to the next whole minute. Runs of the sample project count too.
            Connection tests are free.
          </p>
          {trial ? (
            <p>
              The {TRIAL_LIMITS.days}-day trial includes {TRIAL_LIMITS.projects} projects plus the
              sample, {TRIAL_LIMITS.repositories} repositories, {TRIAL_LIMITS.environments}{" "}
              environments across the workspace (CI environments come with their projects and are
              not counted) and {TRIAL_LIMITS.computeMinutes} compute minutes, however you use them.
              When the minutes are used up or the trial ends, new runs are paused; nothing is
              deleted.
            </p>
          ) : null}
        </div>
      </Card>
      <Card title="Invoices and cost allocation">
        <p className="px-4 py-3 text-sm text-fg-muted">
          This workspace is not connected to a billing provider yet, so there are no plans to pick,
          invoices, payment methods or per-team budgets to show. Seat counts above come from
          workspace memberships and run counts from the runs table.
        </p>
      </Card>
    </>
  );
}
