import type { NodeStatus } from "@starfield/contracts";
import {
  BarStrip,
  Button,
  Card,
  cn,
  EmptyState,
  FactsGrid,
  MetaChip,
  PageHeader,
  Spinner,
  type Status,
  StatusDot,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsList,
  TabsTrigger,
  toast,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ExternalLink, Play, Share2 } from "lucide-react";
import { useState } from "react";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { type TestModal, TestModals } from "@/features/tests/TestModals";
import {
  modelColumnsQuery,
  modelDetailQuery,
  modelRunsQuery,
  modelSqlQuery,
  useRunModel,
} from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";
import { keepEnv } from "@/lib/search";

export type ModelTab = "columns" | "runs" | "sql";

const dotOf: Record<NodeStatus, Status> = {
  ok: "ok",
  warn: "warn",
  fail: "err",
  skipped: "neutral",
  unknown: "neutral",
};
const resultWord: Record<NodeStatus, string> = {
  ok: "Success",
  warn: "Warning",
  fail: "Failed",
  skipped: "Skipped",
  unknown: "Unknown",
};

export function ModelDetailPage({
  workspace,
  project,
  model,
  env,
  tab,
  onTab,
}: {
  workspace: string;
  project: string;
  model: string;
  env: string;
  tab: ModelTab;
  onTab: (tab: ModelTab) => void;
}) {
  const { data } = useSuspenseQuery(modelDetailQuery(workspace, project, model, env));
  const go = useProjectNav(workspace, project);
  const run = useRunModel(workspace, project);
  // Queuing a build needs requireProjectRole "developer" on the API (models.ts POST
  // .../models/:model/run); a viewer only reads.
  const canEdit = useCanEdit(workspace, project);
  const [modal, setModal] = useState<TestModal>(null);

  return (
    <>
      <PageHeader
        title={data.id}
        mono
        meta={
          <>
            <MetaChip filled>{data.materialization}</MetaChip>
            {data.folder ? <MetaChip filled>{data.folder}</MetaChip> : null}
            {data.tags.map((t) => (
              <MetaChip key={t} filled>
                tag: {t}
              </MetaChip>
            ))}
            <span className="w-full text-fg-muted">
              {data.description || "No description in the dbt project."}
              {data.owner ? (
                <>
                  {" "}
                  Owned by <span className="font-medium text-fg">{data.owner}</span>.
                </>
              ) : null}
            </span>
          </>
        }
        actions={
          <>
            <Button variant="secondary" size="xl" asChild>
              <Link
                to="/w/$workspace/p/$project/lineage"
                params={{ workspace, project }}
                search={(prev: { env?: string }) => ({ ...keepEnv(prev), model: data.id })}
              >
                <Share2 className="size-3.5" aria-hidden /> Lineage
              </Link>
            </Button>
            {data.github ? (
              <Button variant="secondary" size="xl" asChild>
                <a href={data.github} target="_blank" rel="noreferrer">
                  <ExternalLink className="size-3.5" aria-hidden /> Open in GitHub
                </a>
              </Button>
            ) : null}
            {canEdit ? (
              <Button
                variant="primary"
                size="xl"
                loading={run.isPending}
                onClick={() =>
                  run.mutate(
                    { model: data.id, selector: data.selector, env },
                    {
                      onSuccess: (r) => {
                        if (r.run) {
                          toast.success(
                            `Queued #${r.run.number} · dbt build --select ${data.selector}`,
                          );
                          go(`runs/${r.run.id}`);
                        }
                      },
                      onError: (e) =>
                        toast.error(e instanceof Error ? e.message : "Could not queue the run"),
                    },
                  )
                }
              >
                <Play className="size-3.5" aria-hidden /> Run
                <span className="font-mono text-sm opacity-85">{data.selector}</span>
              </Button>
            ) : null}
          </>
        }
      />

      {/* The decision strip: what happened last time, and what to do about it. */}
      <section
        className={cn(
          "flex flex-wrap items-center gap-3.5 rounded-md border px-4 py-3",
          {
            err: "border-err-border bg-err-subtle",
            warn: "border-warn-border bg-warn-subtle",
            ok: "border-ok-border bg-surface",
            neutral: "border-border bg-surface",
          }[data.decision.tone],
        )}
      >
        {/* The bar-pip: status inline in cards (Guidelines), a 3×26 bar in the tone. */}
        <span
          aria-hidden
          className={cn(
            "mt-0.5 block h-[26px] w-[3px] shrink-0 rounded-[2px]",
            { err: "bg-err", warn: "bg-warn", ok: "bg-ok", neutral: "bg-neutral" }[
              data.decision.tone
            ],
          )}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium text-fg">{data.decision.title}</span>
          <span
            className={cn(
              data.decision.tone === "err"
                ? "text-err-fg"
                : data.decision.tone === "warn"
                  ? "text-warn-fg"
                  : "text-fg-muted",
            )}
          >
            {data.decision.body}
          </span>
        </div>
        {data.decision.run ? (
          <button
            type="button"
            className="whitespace-nowrap font-semibold text-fg hover:underline"
            onClick={() => go(`runs/${data.decision.run?.id}`)}
          >
            View run #{data.decision.run.number}
          </button>
        ) : null}
        {data.decision.failing ? (
          <button
            type="button"
            className="whitespace-nowrap font-semibold text-fg hover:underline"
            onClick={() =>
              setModal({
                kind: "rows",
                test: data.decision.failing?.test ?? "",
                total: data.decision.failing?.rows ?? 0,
              })
            }
          >
            Failing rows
          </button>
        ) : null}
      </section>

      <div className="flex items-start gap-6">
        <Card className="min-w-0 flex-1">
          <Tabs value={tab} onValueChange={(v) => onTab(v as ModelTab)}>
            <TabsList>
              <TabsTrigger value="columns" count={data.counts.columns}>
                Columns
              </TabsTrigger>
              <TabsTrigger value="runs" count={data.counts.runs}>
                Runs
              </TabsTrigger>
              <TabsTrigger value="sql">SQL</TabsTrigger>
            </TabsList>
          </Tabs>
          {tab === "columns" ? (
            <ColumnsTab workspace={workspace} project={project} model={model} />
          ) : tab === "runs" ? (
            <RunsTab workspace={workspace} project={project} model={model} env={env} />
          ) : (
            <SqlTab workspace={workspace} project={project} model={model} />
          )}
        </Card>

        <div className="flex w-75 shrink-0 flex-col gap-[18px]">
          <Card>
            <FactsGrid
              labelWidth={104}
              className="gap-y-2.5 px-4 py-2.5"
              rows={data.facts.map((f) => ({
                label: f.key,
                mono: f.mono,
                value: (
                  <span className="block truncate" title={f.value}>
                    {f.value}
                  </span>
                ),
              }))}
            />
          </Card>

          <Card bodyClassName="flex flex-col gap-2 p-3.5">
            <span className="text-xs font-medium tracking-wide text-fg-subtle uppercase">
              Neighbours
            </span>
            {(["upstream", "downstream"] as const).map((dir) => {
              const rows = data.neighbours.filter((n) => n.direction === dir);
              return (
                <div key={dir} className="flex flex-col gap-1">
                  {rows.length === 0 ? (
                    <div className="flex items-center gap-2">
                      <span className="w-[74px] shrink-0 text-xs text-fg-subtle">{dir}</span>
                      <span className="text-sm text-fg-subtle">
                        none · this is a {dir === "upstream" ? "root" : "leaf"}
                      </span>
                    </div>
                  ) : (
                    rows.map((n) => (
                      <div key={`${n.direction}-${n.id}`} className="flex items-center gap-2">
                        <span className="w-[74px] shrink-0 text-xs text-fg-subtle">
                          {n.direction}
                        </span>
                        <StatusDot status={dotOf[n.status]} className="size-1.5" />
                        <Link
                          to="/w/$workspace/p/$project/models/$model"
                          params={{ workspace, project, model: n.id }}
                          search={(prev: { env?: string }) => keepEnv(prev)}
                          className="font-mono text-sm hover:underline"
                        >
                          {n.id}
                        </Link>
                      </div>
                    ))
                  )}
                </div>
              );
            })}
          </Card>

          <Card bodyClassName="flex flex-col gap-1.5 p-3.5">
            <span className="text-xs font-medium tracking-wide text-fg-subtle uppercase">
              Last {data.history.length || 14} builds
            </span>
            {data.history.length === 0 ? (
              <span className="text-sm text-fg-subtle">—</span>
            ) : (
              <BarStrip
                className="h-4 gap-[3px]"
                label={`Last ${data.history.length} builds`}
                items={data.history.map((h) => ({
                  status: dotOf[h.status],
                  title: `#${h.number} · ${resultWord[h.status]}`,
                }))}
              />
            )}
            <span className="text-sm text-fg-subtle">{data.historyNote}</span>
          </Card>
        </div>
      </div>
      <TestModals
        workspace={workspace}
        project={project}
        modal={modal}
        onClose={() => setModal(null)}
      />
    </>
  );
}

function ColumnsTab({
  workspace,
  project,
  model,
}: {
  workspace: string;
  project: string;
  model: string;
}) {
  const { data, isLoading } = useQuery(modelColumnsQuery(workspace, project, model, true));
  const go = useProjectNav(workspace, project);
  if (isLoading || !data) return <Loading />;
  if (data.columns.length === 0)
    return (
      <EmptyState
        title="No columns documented."
        description="Columns come from the dbt project's schema.yml and, where available, the warehouse catalog. Add either and they appear here."
      />
    );
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Column</TableHead>
            <TableHead className="w-[110px]">Type</TableHead>
            <TableHead>Description</TableHead>
            <TableHead className="w-[190px]">Tests</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.columns.map((c) => (
            <TableRow key={c.name}>
              <TableCell className="font-mono text-sm font-medium">{c.name}</TableCell>
              <TableCell className="font-mono text-sm text-fg-muted">{c.type || "—"}</TableCell>
              <TableCell className="text-fg-muted">{c.description || "—"}</TableCell>
              <TableCell>
                <span className="flex flex-wrap gap-1">
                  {c.tests.map((t) => (
                    <MetaChip
                      key={t.label}
                      tone={t.tone}
                      mono
                      className="h-5 px-2 text-2xs whitespace-nowrap"
                    >
                      {t.label}
                    </MetaChip>
                  ))}
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {data.untested > 0 ? (
        <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm text-fg-subtle">
          <span>
            {data.untested} column{data.untested === 1 ? " has" : "s have"} no test.
            {data.suggested.length ? " Start with:" : ""}
          </span>
          {data.suggested.map((s) => (
            <button
              key={s}
              type="button"
              className="rounded-[6px] border border-dashed border-border-strong px-2 font-mono text-xs hover:bg-hover"
              onClick={() => go("tests", { search: { tab: "coverage" } })}
            >
              {s}
            </button>
          ))}
          {data.suggested.length ? (
            <>
              <span className="flex-1" />
              <Button
                variant="link"
                size="sm"
                onClick={() => go("tests", { search: { tab: "coverage" } })}
              >
                See test coverage
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function RunsTab({
  workspace,
  project,
  model,
  env,
}: {
  workspace: string;
  project: string;
  model: string;
  env: string;
}) {
  const [page, setPage] = useState(1);
  const go = useProjectNav(workspace, project);
  const { data, isLoading } = useQuery(modelRunsQuery(workspace, project, model, env, page, true));
  if (isLoading || !data) return <Loading />;
  if (data.rows.length === 0)
    return (
      <EmptyState
        title="This node has not run in this environment."
        description="Every execution dbt reports for this node shows up here, newest first."
      />
    );
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[90px]">Run</TableHead>
            <TableHead>Job</TableHead>
            <TableHead className="w-[120px]">Result</TableHead>
            <TableHead className="w-[90px]">Duration</TableHead>
            <TableHead className="w-[90px]">Rows</TableHead>
            <TableHead className="w-[130px]">Started</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.rows.map((r) => (
            <TableRow key={r.runId} onClick={() => go(`runs/${r.runId}`)}>
              <TableCell className="font-mono text-sm text-accent">#{r.number}</TableCell>
              <TableCell className="font-mono text-sm text-fg-muted">{r.job}</TableCell>
              <TableCell>
                <span className="flex items-center gap-1.5">
                  <StatusDot status={dotOf[r.status]} />
                  {resultWord[r.status]}
                </span>
              </TableCell>
              <TableCell className="font-mono text-sm">
                {(r.durationMs / 1000).toFixed(1)}s
              </TableCell>
              <TableCell className="font-mono text-sm">{r.rows ?? "—"}</TableCell>
              <TableCell className="text-fg-muted">{r.when}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {data.pages > 1 ? (
        <div className="flex items-center gap-2 px-4 py-2.5 text-sm text-fg-muted">
          <span className="flex-1">
            {data.total} executions · page {data.page} of {data.pages}
          </span>
          <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Newer
          </Button>
          <Button size="sm" disabled={page >= data.pages} onClick={() => setPage((p) => p + 1)}>
            Older
          </Button>
        </div>
      ) : null}
    </>
  );
}

function SqlTab({
  workspace,
  project,
  model,
}: {
  workspace: string;
  project: string;
  model: string;
}) {
  const [which, setWhich] = useState<"source" | "compiled">("source");
  const { data, isLoading } = useQuery(modelSqlQuery(workspace, project, model, true));
  if (isLoading || !data) return <Loading />;
  const sql = which === "source" ? data.source : data.compiled;
  return (
    <>
      <div className="flex items-center gap-2 border-b border-border-subtle bg-surface-subtle px-3 py-2 text-sm">
        <div className="flex gap-0.5 rounded-sm bg-surface-inset p-0.5 font-medium">
          {(["source", "compiled"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setWhich(k)}
              className={`rounded-xs px-2.5 py-0.5 capitalize ${
                which === k ? "bg-surface text-fg shadow-sm" : "text-fg-muted"
              }`}
            >
              {k}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <span className="truncate font-mono text-xs text-fg-subtle">
          {data.path}
          {data.run ? ` · from run #${data.run.number}` : ""}
        </span>
      </div>
      {sql ? (
        <pre className="overflow-auto p-4 font-mono text-sm leading-[18px]">{sql}</pre>
      ) : (
        <EmptyState
          title={`No ${which} SQL for this node.`}
          description={
            which === "compiled"
              ? "dbt only writes compiled SQL for nodes it builds; seeds and sources have none."
              : "This node has no SQL in the project — seeds are CSV files."
          }
        />
      )}
    </>
  );
}

const Loading = () => (
  <div className="flex items-center gap-2 p-4 text-fg-muted">
    <Spinner /> Loading…
  </div>
);
