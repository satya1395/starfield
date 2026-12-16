import type { AlertEvent, IssueSummary } from "@starfield/contracts";
import {
  Badge,
  BarStrip,
  Button,
  Card,
  Chip,
  cn,
  EmptyState,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Spinner,
  StatTile,
  StatusDot,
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
import { useNavigate } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { issueDetailQuery, issuesQuery, projectQuery, useIssuesAction } from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";

export type IssuesStatus = "open" | "muted" | "resolved";
type Sev = "all" | "error" | "warning";
type Group = "signature" | "model";

const kinds = [
  "All types",
  "Test failure",
  "Compilation",
  "Freshness",
  "Warehouse",
  "Timeout",
  "Credentials",
] as const;
const eventFor: Record<IssueSummary["kind"], AlertEvent> = {
  "Test failure": "test_failed",
  Freshness: "source_stale",
  Compilation: "run_failed",
  Timeout: "run_duration",
  Credentials: "credential_expiry",
  Warehouse: "issue_regressed",
};
const untilLabel = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric" });

export function IssuesPage({
  workspace,
  project,
  env,
  status,
  onStatus,
}: {
  workspace: string;
  project: string;
  env: string;
  status: IssuesStatus;
  onStatus: (s: IssuesStatus) => void;
}) {
  const { data } = useSuspenseQuery(issuesQuery(workspace, project, env));
  const { data: detail } = useSuspenseQuery(projectQuery(workspace, project));
  const act = useIssuesAction(workspace, project);
  const go = useProjectNav(workspace, project);
  // A project viewer may triage nothing: mute, resolve and reopen all need requireProjectRole
  // "developer" on the API (quality.ts /issues/actions).
  const canEdit = useCanEdit(workspace, project);
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [sev, setSev] = useState<Sev>("all");
  const [kind, setKind] = useState<(typeof kinds)[number]>("All types");
  const [group, setGroup] = useState<Group>("signature");
  const [sort, setSort] = useState<{ key: "title" | "count" | "last"; dir: "asc" | "desc" }>({
    key: "last",
    dir: "desc",
  });
  const [open, setOpen] = useState<string | null>(null);

  const envName = detail.environments.find((e) => e.slug === env)?.name ?? env;
  const needle = q.trim().toLowerCase();
  const base = data.issues.filter(
    (i) =>
      (!needle ||
        i.title.toLowerCase().includes(needle) ||
        i.example.toLowerCase().includes(needle) ||
        i.models.some((m) => m.includes(needle)) ||
        i.jobs.some((j) => j.includes(needle))) &&
      (sev === "all" || i.severity === sev) &&
      (kind === "All types" || i.kind === kind),
  );
  const count = (s: IssuesStatus) => base.filter((i) => i.status === s).length;
  const openIssues = data.issues.filter((i) => i.status === "open");
  const errors = openIssues.filter((i) => i.severity === "error").length;

  const rows = useMemo(() => {
    const dir = sort.dir === "asc" ? 1 : -1;
    return base
      .filter((i) => i.status === status)
      .sort((a, b) => {
        if (sort.key === "title") return a.title.localeCompare(b.title) * dir;
        if (sort.key === "count") return (a.count - b.count) * dir;
        return (Date.parse(a.lastSeenAt) - Date.parse(b.lastSeenAt)) * dir;
      });
  }, [base, status, sort]);

  const createRule = (i: IssueSummary) =>
    navigate({
      to: "/w/$workspace/p/$project/alerts",
      params: { workspace, project },
      search: {
        rule: "new",
        name: `Alert · ${i.title}`,
        event: eventFor[i.kind],
        severity: i.severity === "error" ? "error" : "any",
        jobs: i.jobs.join(","),
        selector: i.models[0] ? `+${i.models[0]}` : "",
      },
    });

  const byModel = useMemo(() => {
    const map = new Map<string, IssueSummary[]>();
    for (const i of openIssues) for (const m of i.models) map.set(m, [...(map.get(m) ?? []), i]);
    return Array.from(map.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [openIssues]);

  const sortMark = (k: typeof sort.key) =>
    sort.key === k ? (sort.dir === "asc" ? " ↑" : " ↓") : "";

  if (!data.scoped)
    return (
      <>
        <PageHeader title="Issues" meta={<span className="text-fg-subtle">{envName}</span>} />
        <Card>
          <EmptyState
            title={`No issues recorded for ${envName}.`}
            description="Issues are raised by the runs that hit them. Switch back to Production, or run a job in this environment."
          />
        </Card>
      </>
    );

  return (
    <>
      <PageHeader
        title="Issues"
        meta={
          <span className="text-fg-subtle">
            Errors and warnings grouped by signature · last 30 days · {envName}
          </span>
        }
        actions={
          <>
            <SegmentedControl
              aria-label="Group by"
              value={group}
              onValueChange={(v) => setGroup(v as Group)}
              options={[
                { value: "signature", label: "By signature" },
                { value: "model", label: "By model" },
              ]}
            />
            <Button onClick={() => go("alerts")}>
              <Bell className="size-3.5" aria-hidden /> Configure alerts
            </Button>
          </>
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Open issues"
          value={openIssues.length}
          sub={`${errors} errors · ${openIssues.length - errors} warnings`}
          tone={errors ? "err" : "default"}
          onClick={() => {
            onStatus("open");
            setSev("all");
            setKind("All types");
            setGroup("signature");
          }}
        />
        <StatTile
          label="New this week"
          value={openIssues.filter((i) => i.isNew).length}
          sub={`${openIssues.filter((i) => i.regressed).length} regressed`}
          onClick={() => onStatus("open")}
        />
        <StatTile
          label="Affected models"
          value={new Set(openIssues.flatMap((i) => i.models)).size}
          sub="models with an open issue"
          onClick={() => setGroup("model")}
        />
        <StatTile
          label="Resolved · 7d"
          value={data.issues.filter((i) => i.status === "resolved").length}
          sub="closed in the last week"
          onClick={() => onStatus("resolved")}
        />
      </div>
      <Card>
        <Toolbar>
          <SearchInput
            value={q}
            onValueChange={setQ}
            placeholder="Filter by message, model or job"
            aria-label="Filter issues"
            className="w-[220px]"
          />
          <SegmentedControl
            aria-label="Status"
            value={status}
            onValueChange={(v) => onStatus(v as IssuesStatus)}
            options={[
              {
                value: "open",
                label: "Open",
                count: count("open"),
                countTone: count("open") ? "err" : "neutral",
              },
              { value: "muted", label: "Muted", count: count("muted") },
              { value: "resolved", label: "Resolved", count: count("resolved"), countTone: "ok" },
            ]}
          />
          <span className="flex gap-1">
            {(["all", "error", "warning"] as const).map((s) => (
              <Chip key={s} selected={sev === s} onClick={() => setSev(s)}>
                {s !== "all" ? (
                  <StatusDot status={s === "error" ? "err" : "warn"} className="size-1.5" />
                ) : null}
                {s === "all" ? "Any severity" : s === "error" ? "Error" : "Warning"}
              </Chip>
            ))}
          </span>
          <span className="flex flex-wrap gap-1">
            {kinds.map((k) => (
              <Chip key={k} selected={kind === k} onClick={() => setKind(k)}>
                {k}
              </Chip>
            ))}
          </span>
        </Toolbar>
        {group === "model" ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Model</TableHead>
                <TableHead className="w-[110px]">Open issues</TableHead>
                <TableHead>Issues</TableHead>
                <TableHead className="w-[120px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {byModel.map(([model, list]) => (
                <TableRow key={model}>
                  <TableCell mono>{model}</TableCell>
                  <TableCell>
                    <span className="flex items-center gap-1.5">
                      <StatusDot
                        status={list.some((i) => i.severity === "error") ? "err" : "warn"}
                      />
                      <span className="font-mono text-sm">{list.length}</span>
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      {list.map((i) => (
                        <Badge key={i.id}>{i.title}</Badge>
                      ))}
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      onClick={() => {
                        setGroup("signature");
                        setQ(model);
                      }}
                    >
                      Show issues
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : rows.length === 0 ? (
          <EmptyState
            title={status === "open" ? "No open issues match." : "Nothing here."}
            description={
              status === "open"
                ? "Widen the filters, or check Muted and Resolved."
                : "Issues you mute or resolve show up here."
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <button
                    type="button"
                    className="uppercase hover:text-fg"
                    onClick={() =>
                      setSort((s) => ({
                        key: "title",
                        dir: s.key === "title" && s.dir === "asc" ? "desc" : "asc",
                      }))
                    }
                  >
                    Issue{sortMark("title")}
                  </button>
                </TableHead>
                <TableHead className="w-[110px]">Type</TableHead>
                <TableHead className="w-[150px]">
                  <button
                    type="button"
                    className="uppercase hover:text-fg"
                    onClick={() =>
                      setSort((s) => ({
                        key: "count",
                        dir: s.key === "count" && s.dir === "desc" ? "asc" : "desc",
                      }))
                    }
                  >
                    Occurrences · 14d{sortMark("count")}
                  </button>
                </TableHead>
                <TableHead className="w-[140px]">
                  <button
                    type="button"
                    className="uppercase hover:text-fg"
                    onClick={() =>
                      setSort((s) => ({
                        key: "last",
                        dir: s.key === "last" && s.dir === "desc" ? "asc" : "desc",
                      }))
                    }
                  >
                    Last seen{sortMark("last")}
                  </button>
                </TableHead>
                <TableHead className="w-[170px]">Affected</TableHead>
                <TableHead className="w-[130px]">Status</TableHead>
                <TableHead className="w-[200px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((i) => (
                <Fragment key={i.id}>
                  <TableRow
                    clickable
                    selected={open === i.id}
                    onClick={() => setOpen(open === i.id ? null : i.id)}
                    className={cn(i.status !== "open" && "opacity-70")}
                  >
                    <TableCell>
                      <span className="flex flex-col gap-0.5">
                        <span className="flex items-center gap-1.5 font-medium">
                          <StatusDot status={i.severity === "error" ? "err" : "warn"} />
                          {i.title}
                          {i.isNew ? <Badge tone="err">New</Badge> : null}
                          {i.regressed && i.status === "open" ? (
                            <Badge tone="warn">Regressed</Badge>
                          ) : null}
                        </span>
                        <span className="truncate font-mono text-xs text-fg-subtle">
                          {i.example}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge>{i.kind}</Badge>
                    </TableCell>
                    <TableCell>
                      <span className="flex items-center gap-2">
                        <span className="w-6 font-mono">{i.count}</span>
                        {i.trend ? (
                          <BarStrip
                            height="sm"
                            className="w-[64px]"
                            label={`${i.count} occurrences in 14 days`}
                            items={i.trend.split("").map((d) => ({
                              status:
                                d === "0" ? "neutral" : i.severity === "error" ? "err" : "warn",
                            }))}
                          />
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col">
                        <span className="whitespace-nowrap">{i.lastSeen}</span>
                        {i.firstSeen ? (
                          <span className="text-xs text-fg-subtle">first {i.firstSeen}</span>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col">
                        <span className="font-mono text-xs">{i.jobs.join(", ")}</span>
                        <span className="text-xs text-fg-subtle">
                          {i.models.length
                            ? `${i.models.length} models · ${i.models.slice(0, 2).join(", ")}`
                            : "no model"}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell
                      className={cn(
                        "font-medium",
                        i.status === "open"
                          ? "text-err-fg"
                          : i.status === "resolved"
                            ? "text-ok-fg"
                            : "text-fg-subtle",
                      )}
                    >
                      {i.status === "open"
                        ? "Open"
                        : i.status === "muted"
                          ? i.mutedUntil
                            ? `Muted until ${untilLabel(i.mutedUntil)}`
                            : "Muted"
                          : "Resolved"}
                    </TableCell>
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      <span className="inline-flex gap-1">
                        {i.latestRunId ? (
                          <Button size="sm" onClick={() => go(`runs/${i.latestRunId}`)}>
                            Latest run
                          </Button>
                        ) : null}
                        {!canEdit ? null : i.status === "open" ? (
                          <>
                            <Button
                              size="sm"
                              onClick={() =>
                                act.mutate(
                                  { action: "mute", id: i.id },
                                  { onSuccess: () => toast(`Muted for 7 days: ${i.title}`) },
                                )
                              }
                            >
                              Mute
                            </Button>
                            <Button
                              size="sm"
                              onClick={() =>
                                act.mutate(
                                  { action: "resolve", id: i.id },
                                  {
                                    onSuccess: () =>
                                      toast.success(
                                        `Resolved: ${i.title} · reopens automatically if it recurs`,
                                      ),
                                  },
                                )
                              }
                            >
                              Resolve
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            onClick={() =>
                              act.mutate(
                                { action: "reopen", id: i.id },
                                { onSuccess: () => toast.info(`Reopened: ${i.title}`) },
                              )
                            }
                          >
                            Reopen
                          </Button>
                        )}
                      </span>
                    </TableCell>
                  </TableRow>
                  {open === i.id ? (
                    <ExpandedRow
                      workspace={workspace}
                      project={project}
                      issue={i}
                      canEdit={canEdit}
                      onRun={(id) => go(`runs/${id}`)}
                      onCreateRule={() => createRule(i)}
                      onMute={() =>
                        act.mutate(
                          { action: "mute", id: i.id },
                          { onSuccess: () => toast(`Muted for 7 days: ${i.title}`) },
                        )
                      }
                      onResolve={() =>
                        act.mutate(
                          { action: "resolve", id: i.id },
                          {
                            onSuccess: () =>
                              toast.success(
                                `Resolved: ${i.title} · reopens automatically if it recurs`,
                              ),
                          },
                        )
                      }
                    />
                  ) : null}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}

function ExpandedRow({
  workspace,
  project,
  issue,
  canEdit,
  onRun,
  onCreateRule,
  onMute,
  onResolve,
}: {
  workspace: string;
  project: string;
  issue: IssueSummary;
  canEdit: boolean;
  onRun: (id: string) => void;
  onCreateRule: () => void;
  onMute: () => void;
  onResolve: () => void;
}) {
  const { data } = useQuery(issueDetailQuery(workspace, project, issue.id, true));
  return (
    <tr className="border-b border-border-subtle bg-surface-subtle">
      <td colSpan={7} className="px-4 py-3 pl-8">
        {!data ? (
          <span className="flex items-center gap-2 text-sm text-fg-subtle">
            <Spinner size={12} /> Loading
          </span>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr_1fr]">
            <section className="flex flex-col gap-2">
              <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                Latest occurrence
              </h4>
              <pre className="overflow-x-auto rounded-md bg-console px-3 py-2 font-mono text-xs leading-[18px] whitespace-pre-wrap text-console-fg-strong">
                {data.full || issue.example}
              </pre>
              <p className="rounded-md border border-border bg-surface px-3 py-2 text-sm">
                <strong>What to do</strong> · {data.hint}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {issue.latestRunId ? (
                  <Button size="sm" onClick={() => onRun(issue.latestRunId as string)}>
                    Open latest run
                  </Button>
                ) : null}
                {canEdit ? (
                  <Button size="sm" onClick={onCreateRule}>
                    Create alert rule
                  </Button>
                ) : null}
                {canEdit && issue.status === "open" ? (
                  <>
                    <Button size="sm" onClick={onMute}>
                      Mute 7d
                    </Button>
                    <Button size="sm" onClick={onResolve}>
                      Mark resolved
                    </Button>
                  </>
                ) : null}
              </div>
            </section>
            <section className="flex flex-col gap-2">
              <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                Affected models
              </h4>
              {data.models.length ? (
                <ul className="font-mono text-xs">
                  {data.models.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              ) : (
                <span className="text-xs text-fg-subtle">Not tied to a model</span>
              )}
            </section>
            <section className="flex flex-col gap-2">
              <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                Occurrences
              </h4>
              <ul className="flex flex-col gap-1 text-xs">
                {data.occurrences.map((o) => (
                  <li key={o.runId} className="flex items-center gap-2">
                    <button
                      type="button"
                      className="font-mono text-accent hover:underline"
                      onClick={() => onRun(o.runId)}
                    >
                      {o.run}
                    </button>
                    <span className="font-mono">{o.job}</span>
                    <span className="text-fg-subtle">{o.when}</span>
                  </li>
                ))}
                {data.more ? (
                  <li className="text-fg-subtle">and {data.more} more in the last 30 days</li>
                ) : null}
                {data.occurrences.length === 0 ? (
                  <li className="text-fg-subtle">No run attached.</li>
                ) : null}
              </ul>
            </section>
          </div>
        )}
      </td>
    </tr>
  );
}
