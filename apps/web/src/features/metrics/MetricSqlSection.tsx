import {
  METRIC_PANEL_GRAINS,
  type MetricHealthState,
  type MetricPanelGrain,
  type MetricPanelSql,
} from "@starfield/contracts";
import {
  Alert,
  Button,
  CodeBlock,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Spinner,
} from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, EyeOff } from "lucide-react";
import { useId } from "react";
import type { useProjectNav } from "@/features/shell/useProjectNav";
import { metricSqlQuery } from "@/lib/api/queries";
import { metricLabel } from "@/lib/status";

/** What the SQL is asked for; the route keeps it in the URL. */
export interface MetricSqlChoice {
  grain: MetricPanelGrain;
  split: string | null;
}

const grainLabel: Record<MetricPanelGrain, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
  total: "One total",
};

const NOTHING = "";
const LINES = 12;

const or = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;

/** The verb that makes a sentence of a state's label: "is Broken", "has a Test warning". */
const verb: Record<MetricHealthState, string> = {
  healthy: "is",
  broken: "is",
  old_data: "has",
  failed_test: "has a",
  test_warning: "has a",
};

/** A labelled menu that picks one value: "One row per [Month ▾]". */
function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; mono?: boolean; meta?: string | null }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  const current = options.find((o) => o.value === value);
  const text = (o: { label: string; mono?: boolean }) => (
    <span className={cn("truncate", o.mono && "font-mono text-xs")}>{o.label}</span>
  );
  return (
    <span className="flex min-w-0 items-center gap-2 text-sm">
      <span id={`${id}-label`} className="shrink-0">
        {label}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button id={id} aria-labelledby={`${id}-label ${id}`} className="min-w-0 px-2.5 text-sm">
            {current ? text(current) : null}
            <ChevronDown className="size-3 shrink-0 text-fg-subtle" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-[320px] w-[228px] overflow-y-auto">
          <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
            {options.map((o) => (
              <DropdownMenuRadioItem key={o.value} value={o.value}>
                {text(o)}
                {o.meta ? (
                  <span className="ml-auto shrink-0 text-xs text-fg-subtle">{o.meta}</span>
                ) : null}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

/** Why there is no SQL, and what would bring it. */
function NoSql({
  missing,
  envName,
  retrying,
  onRetry,
}: {
  missing: NonNullable<MetricPanelSql["missing"]>;
  envName: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  if (missing.reason === "no_build")
    return (
      <Alert tone="neutral" title={`No SQL for ${envName} yet`}>
        starfield writes it from a build's metric definitions. It appears after the next finished
        run in {envName}.
      </Alert>
    );
  if (missing.reason === "branches")
    return (
      <Alert tone="neutral" title={`No SQL in ${envName}`}>
        {envName} builds branches, so its metrics are not the project's own.
        {missing.elsewhere.length ? ` Switch to ${or(missing.elsewhere)} to see the SQL.` : null}
      </Alert>
    );
  if (missing.reason === "refused")
    return (
      <Alert tone="neutral" title="No SQL for this choice">
        {missing.detail}
      </Alert>
    );
  return (
    <Alert
      tone="neutral"
      title="starfield could not write the SQL just now"
      action={
        <Button size="sm" loading={retrying} onClick={onRetry}>
          Try again
        </Button>
      }
    >
      Nothing is wrong with the metric. Try again in a minute.
    </Alert>
  );
}

/**
 * The metric as SQL: what `metric_sql` gives an agent, for a person to read or copy. starfield
 * writes it and does not run it. People see it whatever the metric's health; the notes say what
 * else it reads that has a problem, and whether agents get it.
 */
export function MetricSqlSection({
  workspace,
  project,
  env,
  envName,
  metric,
  choice,
  onChoice,
  go,
}: {
  workspace: string;
  project: string;
  env: string;
  envName: string;
  metric: string;
  choice: MetricSqlChoice;
  onChoice: (patch: Partial<MetricSqlChoice>) => void;
  go: ReturnType<typeof useProjectNav>;
}) {
  const { grain, split } = choice;
  const q = useQuery(
    metricSqlQuery(workspace, project, metric, { env, grain, split: split ?? undefined }),
  );
  // A request that failed on the way reads the same as a compiler that is down: try again.
  const missing: MetricPanelSql["missing"] = q.isError
    ? { reason: "unavailable", detail: "", elsewhere: [] }
    : (q.data?.missing ?? null);
  const splits = q.data?.splits ?? [];
  const choosable = missing?.reason !== "no_build" && missing?.reason !== "branches";
  // The chosen split stays in the menu when there is no list to find it in.
  const unlisted = split && !splits.some((s) => s.name === split) ? split : null;

  return (
    <section className="flex flex-col gap-2.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">SQL</h3>
      {q.isPending ? (
        <Spinner />
      ) : (
        <>
          {choosable ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Choice
                label="One row per"
                value={grain}
                options={METRIC_PANEL_GRAINS.map((g) => ({ value: g, label: grainLabel[g] }))}
                onChange={(g) => onChoice({ grain: g })}
              />
              {splits.length || unlisted || missing ? (
                <Choice
                  label="Split by"
                  value={split ?? NOTHING}
                  options={[
                    { value: NOTHING, label: "Nothing" },
                    ...splits.map((s) => ({
                      value: s.name,
                      label: s.label,
                      mono: true,
                      meta: s.model,
                    })),
                    ...(unlisted
                      ? [
                          {
                            value: unlisted,
                            label: unlisted.split("__").at(-1) ?? unlisted,
                            mono: true,
                          },
                        ]
                      : []),
                  ]}
                  onChange={(s) => onChoice({ split: s || null })}
                />
              ) : null}
            </div>
          ) : null}
          {missing ? (
            <NoSql
              missing={missing}
              envName={envName}
              retrying={q.isFetching}
              onRetry={() => void q.refetch()}
            />
          ) : q.data?.sql ? (
            <Sql
              data={q.data}
              split={split}
              updating={q.isPlaceholderData}
              envName={envName}
              go={go}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

function Sql({
  data,
  split,
  updating,
  envName,
  go,
}: {
  data: MetricPanelSql;
  split: string | null;
  /** The SQL of the last choice, shown while the next loads. */
  updating: boolean;
  envName: string;
  go: ReturnType<typeof useProjectNav>;
}) {
  const { sql, definedIn, heldBack } = data;
  return (
    <div
      className={cn("flex flex-col gap-2.5 transition-opacity", updating && "opacity-50")}
      aria-busy={updating}
    >
      {data.alsoReads.map(({ model, health }) => (
        <Alert key={model} tone="warn">
          {split ? "This split also reads " : "This also reads "}
          <span className="font-mono text-xs">{model}</span>, which {verb[health.state]}{" "}
          <strong className="font-semibold">{metricLabel[health.state]}</strong>
          {health.reason ? `: ${health.reason}` : "."}
        </Alert>
      ))}
      {heldBack ? (
        <Alert tone="neutral">
          <EyeOff className="mr-2 inline size-3.5 align-[-2px] text-fg-muted" aria-hidden />
          Agents do not get this SQL while{" "}
          {heldBack.model ? (
            <span className="font-mono text-xs">{heldBack.model}</span>
          ) : (
            "the metric"
          )}{" "}
          {verb[heldBack.state]} {metricLabel[heldBack.state]}.{" "}
          <Button
            variant="link"
            size="sm"
            className="h-auto px-0 py-0"
            onClick={() => go("agents", { search: { rule: true } })}
          >
            What agents get
          </Button>
        </Alert>
      ) : null}
      {/* While the next one loads there is nothing to copy: this is not the SQL asked for. */}
      <CodeBlock maxLines={LINES} copyText={updating ? undefined : (sql ?? "")}>
        {sql}
      </CodeBlock>
      <p className="text-xs text-fg-muted">
        {data.warehouse} SQL
        {definedIn ? (
          <>
            , from the definitions in{" "}
            <Button
              variant="link"
              size="sm"
              className="h-auto px-0 py-0 text-xs"
              onClick={() => go(`runs/${definedIn.id}`)}
            >
              run #{definedIn.number}
            </Button>
          </>
        ) : null}
        . starfield has not run it.
        {data.unchecked.length
          ? ` No build in ${envName} reported on ${data.unchecked.join(", ")}, so its health is not known.`
          : null}
      </p>
    </div>
  );
}
