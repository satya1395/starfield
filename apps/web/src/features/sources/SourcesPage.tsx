import type { SourceSummary } from "@starfield/contracts";
import {
  Badge,
  Button,
  Card,
  Chip,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  History,
  Input,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Spinner,
  StatTile,
  StatusDot,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Toolbar,
  toast,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { Fragment, useState } from "react";
import { useOpenLineage, useOpenModel } from "@/features/lineage/nav";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { type TestModal, TestModals } from "@/features/tests/TestModals";
import { projectQuery, sourceChecksQuery, sourcesQuery, useSourcesAction } from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";
import { useUrlFilter } from "@/lib/useUrlFilter";

export type SourcesStatus = "all" | "fresh" | "stale" | "error" | "snoozed";

const fmtLag = (m: number) => (m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`);
const stateStatus = { fresh: "ok", stale: "warn", error: "err" } as const;
const stateLabel = { fresh: "Fresh", stale: "Stale", error: "Error" } as const;
const untilLabel = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function SourcesPage({
  workspace,
  project,
  env,
  status,
  q: urlQ,
  onSearch,
}: {
  workspace: string;
  project: string;
  env: string;
  status: SourcesStatus;
  q: string;
  onSearch: (patch: { status?: SourcesStatus; q?: string }) => void;
}) {
  const { data } = useSuspenseQuery(sourcesQuery(workspace, project, env));
  const { data: detail } = useSuspenseQuery(projectQuery(workspace, project));
  const act = useSourcesAction(workspace, project);
  const go = useProjectNav(workspace, project);
  // Checking freshness, snoozing alerts and editing thresholds all need requireProjectRole
  // "developer" on the API (quality.ts /sources/actions); a viewer only reads.
  const canEdit = useCanEdit(workspace, project);
  const openLineage = useOpenLineage(workspace, project);
  const openModel = useOpenModel(workspace, project);
  const [q, setQ] = useUrlFilter(urlQ, (next) => onSearch({ q: next }));
  const [loader, setLoader] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const [thresholds, setThresholds] = useState<{
    name: string;
    warnAfter: string;
    errorAfter: string;
  } | null>(null);
  const [modal, setModal] = useState<TestModal>(null);

  const envName = detail.environments.find((e) => e.slug === env)?.name ?? env;
  const count = (s: SourcesStatus) =>
    s === "all"
      ? data.sources.length
      : s === "snoozed"
        ? data.sources.filter((x) => x.snoozedUntil !== null).length
        : data.sources.filter((x) => x.state === s).length;
  const stale = data.sources.filter((s) => s.state !== "fresh");
  const rows = data.sources.filter(
    (s) =>
      (!q.trim() || s.name.toLowerCase().includes(q.trim().toLowerCase())) &&
      (loader === "all" || s.loader === loader) &&
      (status === "all" || (status === "snoozed" ? s.snoozedUntil !== null : s.state === status)),
  );

  const checkFreshness = (source?: string) =>
    act.mutate(
      { action: source ? "check" : "check_all", source, env },
      {
        onSuccess: (r) => {
          if (r.run) {
            toast.success(`Queued #${r.run.number} · dbt source freshness`);
            go(`runs/${r.run.id}`);
          }
        },
      },
    );

  if (!data.scoped)
    return (
      <>
        <PageHeader title="Sources" meta={<span className="text-fg-subtle">{envName}</span>} />
        <Card>
          <EmptyState
            title={`No freshness results for ${envName} yet.`}
            description="Freshness is recorded by the run that checked it. Run dbt source freshness in this environment, or switch back to Production."
          />
        </Card>
      </>
    );

  // A project with no `sources:` block has nothing to check: say so, instead of an empty filter
  // result and a button that would run nothing.
  if (data.sources.length === 0)
    return (
      <>
        <PageHeader title="Sources" meta={<span className="text-fg-subtle">{envName}</span>} />
        <Card>
          <EmptyState
            title="This project declares no sources."
            description="Sources are warehouse tables dbt reads but does not build, declared in a sources: block in a YAML file. Freshness checks and this screen fill in once the project has some."
          />
        </Card>
      </>
    );

  return (
    <>
      <PageHeader
        title="Sources"
        meta={
          <span className="text-fg-subtle">
            {data.sources.length} sources · {data.loaders.length} loaders · {envName}
          </span>
        }
        actions={
          canEdit ? (
            <Button variant="primary" loading={act.isPending} onClick={() => checkFreshness()}>
              <Play className="size-3.5" aria-hidden /> Check freshness now
            </Button>
          ) : undefined
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Fresh"
          value={data.sources.filter((s) => s.state === "fresh").length}
          suffix={`/ ${data.sources.length}`}
          sub="within their thresholds now"
          onClick={() => onSearch({ status: "fresh" })}
        />
        <StatTile
          label="Stale or erroring"
          value={stale.length}
          sub={stale[0] ? `${stale[0].name} · blocks ${stale[0].usedBy} models` : "Nothing stale"}
          tone={stale.length ? "warn" : "default"}
          onClick={() => onSearch({ status: "stale" })}
        />
        <StatTile
          label="Median lag"
          value={(() => {
            const xs = data.sources.map((s) => s.lagMinutes).sort((a, b) => a - b);
            if (!xs.length) return "—";
            const m = xs[Math.floor(xs.length / 2)] as number;
            return m < 60
              ? `${m}m`
              : m < 1440
                ? `${Math.floor(m / 60)}h ${m % 60}m`
                : `${Math.floor(m / 1440)}d`;
          })()}
          sub="since last load, across all sources"
        />
        <StatTile
          label="Last check"
          value={data.lastCheck ? `#${data.lastCheck.number}` : "—"}
          sub={data.lastCheck ? data.lastCheck.when : "No run has checked freshness yet"}
          onClick={() => data.lastCheck && go(`runs/${data.lastCheck.id}`)}
        />
      </div>
      <Card>
        <Toolbar>
          <SearchInput
            value={q}
            onValueChange={setQ}
            placeholder="Filter by schema or table"
            aria-label="Filter sources"
            className="w-[220px]"
          />
          <SegmentedControl
            aria-label="Freshness"
            value={status}
            onValueChange={(v) => onSearch({ status: v as SourcesStatus })}
            options={[
              { value: "all", label: "All", count: count("all") },
              { value: "fresh", label: "Fresh", count: count("fresh"), countTone: "ok" },
              {
                value: "stale",
                label: "Stale",
                count: count("stale"),
                countTone: count("stale") ? "warn" : "neutral",
              },
              {
                value: "error",
                label: "Error",
                count: count("error"),
                countTone: count("error") ? "err" : "neutral",
              },
              { value: "snoozed", label: "Snoozed", count: count("snoozed") },
            ]}
          />
          <span className="flex flex-wrap gap-1">
            <Chip selected={loader === "all"} onClick={() => setLoader("all")}>
              All loaders
            </Chip>
            {data.loaders.map((l) => (
              <Chip key={l} selected={loader === l} onClick={() => setLoader(l)}>
                {l}
              </Chip>
            ))}
          </span>
          <span className="flex-1" />
          {data.lastCheck ? (
            <Button variant="link" size="sm" onClick={() => go(`runs/${data.lastCheck?.id ?? ""}`)}>
              Last freshness check #{data.lastCheck.number} · {data.lastCheck.when}
            </Button>
          ) : (
            <span className="text-xs text-fg-subtle">No run has checked freshness yet</span>
          )}
        </Toolbar>
        {rows.length === 0 ? (
          <EmptyState title="No sources match these filters." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Source</TableHead>
                <TableHead className="w-[140px]">Freshness</TableHead>
                <TableHead className="w-[90px]">Used by</TableHead>
                <TableHead className="w-[150px]">Checks · 24h</TableHead>
                <TableHead className="w-[150px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => (
                <Fragment key={s.name}>
                  <TableRow
                    clickable
                    selected={open === s.name}
                    onClick={() => setOpen(open === s.name ? null : s.name)}
                  >
                    <TableCell>
                      <span className="flex flex-col">
                        <span className="flex items-center gap-1.5 font-mono text-sm font-medium">
                          {s.name}
                          {s.snoozedUntil ? (
                            <Badge>Snoozed until {untilLabel(s.snoozedUntil)}</Badge>
                          ) : null}
                        </span>
                        <span className="text-xs text-fg-subtle">{s.loader}</span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col gap-0.5">
                        <StatusText status={stateStatus[s.state]}>{stateLabel[s.state]}</StatusText>
                        <span className="text-xs text-fg-subtle">
                          {fmtLag(s.lagMinutes)} behind
                          {s.state !== "fresh" ? ` · warn at ${s.warnAfter}` : ""}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell mono muted>
                      {s.usedBy} models
                    </TableCell>
                    <TableCell>
                      <History history={s.history} />
                    </TableCell>
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      {canEdit ? (
                        <span className="inline-flex gap-1">
                          <Button
                            size="sm"
                            loading={act.isPending}
                            onClick={() => checkFreshness(s.name)}
                          >
                            Check
                          </Button>
                          <Button
                            size="sm"
                            onClick={() =>
                              act.mutate(
                                {
                                  action: s.snoozedUntil ? "unsnooze" : "snooze",
                                  source: s.name,
                                },
                                {
                                  onSuccess: () =>
                                    toast(
                                      s.snoozedUntil
                                        ? `Alerts resumed for ${s.name}`
                                        : `Alerts snoozed 24h for ${s.name}`,
                                    ),
                                },
                              )
                            }
                          >
                            {s.snoozedUntil ? "Unsnooze" : "Snooze"}
                          </Button>
                        </span>
                      ) : null}
                    </TableCell>
                  </TableRow>
                  {open === s.name ? (
                    <ExpandedRow
                      workspace={workspace}
                      project={project}
                      source={s}
                      canEdit={canEdit}
                      onLineage={(model) => openLineage(model)}
                      onThresholds={(warnAfter, errorAfter) =>
                        setThresholds({ name: s.name, warnAfter, errorAfter })
                      }
                      onModel={(m) => openModel(m)}
                    />
                  ) : null}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <ThresholdsDialog
        // The typed values belong to one source: a new one starts with empty fields.
        key={thresholds?.name ?? ""}
        source={thresholds}
        onClose={() => setThresholds(null)}
        onSave={(warnAfter, errorAfter) => {
          const name = thresholds?.name ?? "";
          act.mutate(
            { action: "thresholds", source: name, warnAfter, errorAfter },
            { onSuccess: () => toast.success(`Saved freshness thresholds for ${name}`) },
          );
          setThresholds(null);
        }}
      />
      <TestModals
        workspace={workspace}
        project={project}
        modal={modal}
        onClose={() => setModal(null)}
      />
    </>
  );
}

function ExpandedRow({
  workspace,
  project,
  source,
  canEdit,
  onLineage,
  onThresholds,
  onModel,
}: {
  workspace: string;
  project: string;
  source: SourceSummary;
  canEdit: boolean;
  onLineage: (model: string) => void;
  onThresholds: (warnAfter: string, errorAfter: string) => void;
  onModel: (model: string) => void;
}) {
  const { data } = useQuery(sourceChecksQuery(workspace, project, source.name, true));
  return (
    <tr className="border-b border-border-subtle bg-surface-subtle">
      <td colSpan={5} className="px-4 py-3 pl-8">
        {!data ? (
          <span className="flex items-center gap-2 text-sm text-fg-subtle">
            <Spinner size={12} /> Loading
          </span>
        ) : (
          <div className="grid gap-6 md:grid-cols-[1.4fr_1fr_1fr]">
            <section className="flex flex-col gap-2">
              <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                Loader
              </h4>
              <p className="text-sm">{data.note || "No loader note recorded."}</p>
              <p className="text-xs text-fg-subtle">
                {data.schedule} · {data.rows} rows · {data.columns} columns · warn {data.warnAfter}{" "}
                · error {data.errorAfter} · last loaded {data.lastLoaded}
                {data.file ? (
                  <>
                    {" · defined in "}
                    <span className="font-mono">{data.file}</span>
                  </>
                ) : null}
                {data.loadedAtField ? (
                  <>
                    {" · loaded_at_field "}
                    <span className="font-mono">{data.loadedAtField}</span>
                  </>
                ) : null}
              </p>
              <div className="flex gap-1.5">
                {canEdit ? (
                  <Button size="sm" onClick={() => onThresholds(data.warnAfter, data.errorAfter)}>
                    Edit thresholds
                  </Button>
                ) : null}
                <Button size="sm" onClick={() => onLineage(data.downstream[0] ?? source.name)}>
                  Lineage
                </Button>
              </div>
            </section>
            <section className="flex flex-col gap-2">
              <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                Downstream models
              </h4>
              {data.downstream.length ? (
                <ul className="font-mono text-xs">
                  {data.downstream.map((d) => (
                    <li key={d}>
                      <button
                        type="button"
                        className="hover:text-accent"
                        onClick={() => onModel(d)}
                      >
                        {d}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-xs text-fg-subtle">Nothing depends on this source yet.</span>
              )}
            </section>
            <section className="flex flex-col gap-2">
              <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                Recent checks
              </h4>
              <ul className="flex flex-col gap-1 text-xs">
                {data.checks.map((c) => (
                  <li key={c.runId} className="flex items-center gap-2">
                    <StatusDot status={stateStatus[c.status]} />
                    <span className="font-mono text-accent">{c.run}</span>
                    <span className="font-mono">
                      {c.minutes === null ? "—" : fmtLag(c.minutes)}
                    </span>
                    <span className="text-fg-subtle">{c.when}</span>
                  </li>
                ))}
                {data.checks.length === 0 ? (
                  <li className="text-fg-subtle">No run has checked this source yet.</li>
                ) : null}
              </ul>
            </section>
          </div>
        )}
      </td>
    </tr>
  );
}

function ThresholdsDialog({
  source,
  onClose,
  onSave,
}: {
  source: { name: string; warnAfter: string; errorAfter: string } | null;
  onClose: () => void;
  onSave: (warn: string, error: string) => void;
}) {
  const [warn, setWarn] = useState("");
  const [error, setError] = useState("");
  return (
    <Dialog open={source !== null} onOpenChange={(o) => !o && onClose()}>
      {source ? (
        <DialogContent
          title="Freshness thresholds"
          subtitle={source.name}
          width={480}
          footer={
            <>
              <Button onClick={onClose}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => onSave(warn || source.warnAfter, error || source.errorAfter)}
              >
                Save thresholds
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4 px-5 py-4">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Warn after">
                {({ id }) => (
                  <Input
                    id={id}
                    mono
                    placeholder={source.warnAfter}
                    value={warn}
                    onChange={(e) => setWarn(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Error after">
                {({ id }) => (
                  <Input
                    id={id}
                    mono
                    placeholder={source.errorAfter}
                    value={error}
                    onChange={(e) => setError(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <p className="text-xs text-fg-muted">
              Use dbt duration syntax: <span className="font-mono">30m</span>,{" "}
              <span className="font-mono">2h</span>, <span className="font-mono">1d</span>. Warn
              does not block runs; error fails{" "}
              <span className="font-mono">dbt source freshness</span> and downstream builds that
              depend on it.
            </p>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
