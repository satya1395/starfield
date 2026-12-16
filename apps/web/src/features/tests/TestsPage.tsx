import type { TestSummary, TestsPage as TestsPageData, TestType } from "@starfield/contracts";
import {
  Badge,
  Button,
  Card,
  Chip,
  cn,
  EmptyState,
  History,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Spinner,
  StatTile,
  StatusDot,
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsList,
  TabsTrigger,
  Toolbar,
  toast,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { useOpenLineage } from "@/features/lineage/nav";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { projectQuery, testDetailQuery, testsQuery, useTestsAction } from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";
import { useUrlFilter } from "@/lib/useUrlFilter";
import { type TestModal, TestModals } from "./TestModals";

export type TestsStatus = "all" | "fail" | "warn" | "pass" | "muted";
export type TestsTab = "tests" | "coverage";
type SortKey = "name" | "model" | "type" | "result";

const resultRank = { fail: 3, warn: 2, pass: 1 } as const;

export function TestsPage({
  workspace,
  project,
  env,
  tab,
  status,
  flaky,
  q: urlQ,
  onSearch,
}: {
  workspace: string;
  project: string;
  env: string;
  tab: TestsTab;
  status: TestsStatus;
  flaky: boolean;
  q: string;
  onSearch: (patch: { tab?: TestsTab; status?: TestsStatus; flaky?: boolean; q?: string }) => void;
}) {
  const { data } = useSuspenseQuery(testsQuery(workspace, project, env));
  const { data: detail } = useSuspenseQuery(projectQuery(workspace, project));
  const act = useTestsAction(workspace, project);
  const go = useProjectNav(workspace, project);
  // Mute and re-run need requireProjectRole "developer" on the API
  // (quality.ts /tests/actions); a viewer only reads.
  const canEdit = useCanEdit(workspace, project);
  const [q, setQ] = useUrlFilter(urlQ, (next) => onSearch({ q: next }));
  const [type, setType] = useState<TestType | "all">("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({
    key: "result",
    dir: "desc",
  });
  const [open, setOpen] = useState<string | null>(null);
  const [modal, setModal] = useState<TestModal>(null);

  const envName = detail.environments.find((e) => e.slug === env)?.name ?? env;
  const live = data.tests.filter((t) => !t.muted);
  const fail = live.filter((t) => t.status === "fail").length;
  const warn = live.filter((t) => t.status === "warn").length;
  const muted = data.tests.filter((t) => t.muted).length;

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = data.tests.filter(
      (t) =>
        (!needle ||
          t.name.toLowerCase().includes(needle) ||
          t.model.toLowerCase().includes(needle)) &&
        (type === "all" || t.type === type) &&
        (!flaky || t.flaky) &&
        (status === "all" ? true : status === "muted" ? t.muted : !t.muted && t.status === status),
    );
    const dir = sort.dir === "asc" ? 1 : -1;
    return out.sort((a, b) => {
      const va = sort.key === "result" ? (a.muted ? 0 : resultRank[a.status]) : a[sort.key];
      const vb = sort.key === "result" ? (b.muted ? 0 : resultRank[b.status]) : b[sort.key];
      if (va === vb) return a.name.localeCompare(b.name);
      return (va > vb ? 1 : -1) * dir;
    });
  }, [data.tests, q, type, flaky, status, sort]);

  const toggleSort = (key: SortKey) =>
    setSort((s) => ({
      key,
      dir: s.key === key ? (s.dir === "asc" ? "desc" : "asc") : key === "result" ? "desc" : "asc",
    }));
  const sortMark = (key: SortKey) => (sort.key === key ? (sort.dir === "asc" ? " ↑" : " ↓") : "");

  if (!data.scoped)
    return (
      <>
        <PageHeader title="Tests" meta={<span className="text-fg-subtle">{envName}</span>} />
        <Card>
          <EmptyState
            title={`No test results for ${envName} yet.`}
            description="Test results are recorded by the run that produced them. Run a job in this environment, or switch back to Production."
          />
        </Card>
      </>
    );

  return (
    <>
      <PageHeader
        title="Tests"
        meta={
          <span className="text-fg-subtle">
            {data.total} tests across {data.covered} models · {envName}
          </span>
        }
        actions={
          <>
            <Button size="xl" onClick={() => onSearch({ tab: "coverage" })}>
              Add test
            </Button>
            {canEdit ? (
              <Button
                variant="primary"
                size="xl"
                loading={act.isPending}
                onClick={() =>
                  act.mutate(
                    { action: "run_all", env },
                    {
                      onSuccess: (r) => {
                        if (r.run) {
                          toast.success(`Queued ${r.run.number} · dbt test`);
                          go(`runs/${r.run.id}`);
                        }
                      },
                    },
                  )
                }
              >
                <Play className="size-3.5" aria-hidden /> Run all tests
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-5">
        <StatTile
          label="Pass rate"
          value={
            data.total
              ? `${Math.round((data.tests.filter((t) => t.status === "pass").length / data.total) * 1000) / 10}%`
              : "—"
          }
          sub={`${data.total - fail - data.tests.filter((t) => t.status === "warn").length} of ${data.total} passing`}
          onClick={() => onSearch({ tab: "tests", status: "all" })}
        />
        <StatTile
          label="Failing"
          value={fail}
          sub={fail ? `of ${data.total} tests` : "Nothing failing"}
          tone={fail ? "err" : "default"}
          onClick={() => onSearch({ tab: "tests", status: "fail" })}
        />
        <StatTile
          label="Warnings"
          value={data.tests.filter((t) => t.status === "warn").length}
          sub="warn-level results"
          tone={data.tests.some((t) => t.status === "warn") ? "warn" : "default"}
          onClick={() => onSearch({ tab: "tests", status: "warn" })}
        />
        <StatTile
          label="Flaky · 14d"
          value={data.tests.filter((t) => t.flaky).length}
          sub="pass and fail in the same fortnight"
          onClick={() => onSearch({ tab: "tests", status: "all" })}
        />
        <StatTile
          label="Model coverage"
          value={data.modelsTotal ? `${Math.round((data.covered / data.modelsTotal) * 100)}%` : "—"}
          sub={`${data.covered} of ${data.modelsTotal} models have a test`}
          onClick={() => onSearch({ tab: "coverage" })}
        />
      </div>

      <Card>
        <Tabs value={tab} onValueChange={(v) => onSearch({ tab: v as TestsTab })}>
          <div className="flex items-center pr-4">
            <TabsList className="flex-1">
              <TabsTrigger value="tests" count={data.total}>
                Tests
              </TabsTrigger>
              <TabsTrigger value="coverage" count={`${data.uncovered.length} untested`}>
                Coverage
              </TabsTrigger>
            </TabsList>
            {data.lastFullRun ? (
              <Button
                variant="link"
                size="sm"
                onClick={() => go(`runs/${data.lastFullRun?.id ?? ""}`)}
              >
                Last full run #{data.lastFullRun.number} · {data.lastFullRun.when}
              </Button>
            ) : (
              <span className="text-xs text-fg-subtle">No run has reported tests yet</span>
            )}
          </div>
        </Tabs>

        {tab === "tests" ? (
          <>
            <Toolbar>
              <SearchInput
                value={q}
                onValueChange={setQ}
                placeholder="Filter by test or model"
                aria-label="Filter tests"
                className="w-[220px]"
              />
              <SegmentedControl
                aria-label="Status"
                value={status}
                onValueChange={(v) => onSearch({ status: v as TestsStatus })}
                options={[
                  { value: "all", label: "All", count: data.total },
                  {
                    value: "fail",
                    label: "Failed",
                    count: fail,
                    countTone: fail ? "err" : "neutral",
                  },
                  {
                    value: "warn",
                    label: "Warnings",
                    count: warn,
                    countTone: warn ? "warn" : "neutral",
                  },
                  {
                    value: "pass",
                    label: "Passed",
                    count: data.total - fail - warn - muted,
                    countTone: "ok",
                  },
                  { value: "muted", label: "Muted", count: muted },
                ]}
              />
              <span className="flex flex-wrap gap-1">
                {(
                  [
                    "all",
                    "not_null",
                    "unique",
                    "relationships",
                    "accepted_values",
                    "custom",
                  ] as const
                ).map((t) => (
                  <Chip key={t} mono={t !== "all"} selected={type === t} onClick={() => setType(t)}>
                    {t === "all" ? "All types" : t}
                  </Chip>
                ))}
              </span>
              <span className="flex-1" />
              <Chip selected={flaky} onClick={() => onSearch({ flaky: !flaky })}>
                Flaky only
              </Chip>
            </Toolbar>
            {rows.length === 0 ? (
              <EmptyState title="No tests match these filters." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <SortButton onClick={() => toggleSort("name")}>
                        Test{sortMark("name")}
                      </SortButton>
                    </TableHead>
                    <TableHead className="w-[150px]">
                      <SortButton onClick={() => toggleSort("model")}>
                        Model{sortMark("model")}
                      </SortButton>
                    </TableHead>
                    <TableHead className="w-[120px]">
                      <SortButton onClick={() => toggleSort("type")}>
                        Type{sortMark("type")}
                      </SortButton>
                    </TableHead>
                    <TableHead className="w-[110px]">
                      <SortButton onClick={() => toggleSort("result")}>
                        Last result{sortMark("result")}
                      </SortButton>
                    </TableHead>
                    <TableHead className="w-[110px]">14 days</TableHead>
                    <TableHead className="w-[120px]">Last run</TableHead>
                    <TableHead className="w-[170px]" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((t) => (
                    <Fragment key={t.name}>
                      <TestRow
                        t={t}
                        open={open === t.name}
                        onToggle={() => setOpen(open === t.name ? null : t.name)}
                        setModal={setModal}
                        act={act}
                        canEdit={canEdit}
                      />
                      {open === t.name ? (
                        <ExpandedRow
                          workspace={workspace}
                          project={project}
                          env={env}
                          t={t}
                          onRun={(id) => go(`runs/${id}`)}
                          act={act}
                          canEdit={canEdit}
                        />
                      ) : null}
                    </Fragment>
                  ))}
                </TableBody>
              </Table>
            )}
            {rows.length > 0 ? (
              <TableFooter
                shown={rows.length}
                total={data.total}
                noun="tests"
                action={
                  rows.length < data.total ? (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => {
                        setQ("");
                        onSearch({ tab: "tests", status: "all" });
                      }}
                    >
                      Show all
                    </Button>
                  ) : undefined
                }
              />
            ) : null}
          </>
        ) : (
          <CoverageTab data={data} />
        )}
      </Card>
      <TestModals
        workspace={workspace}
        project={project}
        modal={modal}
        onClose={() => setModal(null)}
      />
    </>
  );
}

function SortButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="uppercase hover:text-fg">
      {children}
    </button>
  );
}

type Act = ReturnType<typeof useTestsAction>;

function TestRow({
  t,
  open,
  onToggle,
  setModal,
  act,
  canEdit,
}: {
  t: TestSummary;
  open: boolean;
  onToggle: () => void;
  setModal: (m: TestModal) => void;
  act: Act;
  canEdit: boolean;
}) {
  const status = t.muted
    ? "neutral"
    : t.status === "fail"
      ? "err"
      : t.status === "warn"
        ? "warn"
        : "ok";
  const result = t.muted
    ? "MUTED"
    : t.status === "fail"
      ? `FAIL ${t.rows}`
      : t.status === "warn"
        ? `WARN ${t.rows}`
        : "PASS";
  const tone = t.muted
    ? "text-fg-subtle"
    : t.status === "fail"
      ? "text-err-fg"
      : t.status === "warn"
        ? "text-warn-fg"
        : "text-ok-fg";
  return (
    <TableRow clickable selected={open} onClick={onToggle} className={cn(t.muted && "opacity-55")}>
      <TableCell>
        <span className="flex items-center gap-2">
          <StatusDot status={status} />
          <span
            className={cn("font-mono text-sm", t.status === "fail" && !t.muted && "font-semibold")}
          >
            {t.name}
          </span>
          {t.flaky ? <Badge tone="warn">Flaky</Badge> : null}
          {t.muted ? <Badge>Muted</Badge> : null}
        </span>
      </TableCell>
      <TableCell mono muted>
        {t.model}
      </TableCell>
      <TableCell muted>{t.type}</TableCell>
      <TableCell className={cn("font-mono text-sm font-medium whitespace-nowrap", tone)}>
        {result}
      </TableCell>
      <TableCell>
        <History history={t.history} />
      </TableCell>
      <TableCell muted className="whitespace-nowrap">
        {t.lastRun}
      </TableCell>
      <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
        <span className="inline-flex gap-1">
          {t.rows > 0 ? (
            <Button
              size="sm"
              onClick={() => setModal({ kind: "rows", test: t.name, total: t.rows })}
            >
              Rows
            </Button>
          ) : null}
          <Button size="sm" onClick={() => setModal({ kind: "sql", test: t.name })}>
            SQL
          </Button>
          {canEdit ? (
            <Button
              size="sm"
              onClick={() =>
                act.mutate(
                  { action: t.muted ? "unmute" : "mute", test: t.name },
                  {
                    onSuccess: () =>
                      t.muted
                        ? toast.success(`Unmuted ${t.name}`)
                        : toast(`Muted ${t.name} · will not fail runs`),
                  },
                )
              }
            >
              {t.muted ? "Unmute" : "Mute"}
            </Button>
          ) : null}
        </span>
      </TableCell>
    </TableRow>
  );
}

function ExpandedRow({
  workspace,
  project,
  env,
  t,
  onRun,
  act,
  canEdit,
}: {
  workspace: string;
  project: string;
  env: string;
  t: TestSummary;
  onRun: (id: string) => void;
  act: Act;
  canEdit: boolean;
}) {
  const { data } = useQuery(testDetailQuery(workspace, project, t.name, true));
  const openLineage = useOpenLineage(workspace, project);
  return (
    <tr className="border-b border-border-subtle bg-surface-subtle">
      <td colSpan={7} className="px-4 py-3 pl-10">
        {!data ? (
          <span className="flex items-center gap-2 text-sm text-fg-subtle">
            <Spinner size={12} /> Loading
          </span>
        ) : (
          <div className="grid gap-6 md:grid-cols-[1.4fr_1fr_1fr]">
            <section className="flex flex-col gap-2">
              <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                About
              </h4>
              <p className="text-sm">
                {data.description || "No description in the project's YAML."}
              </p>
              {data.file ? (
                <p className="text-xs text-fg-subtle">
                  Defined in <span className="font-mono">{data.file}</span>
                  {data.owner ? ` · owner ${data.owner}` : ""}
                </p>
              ) : null}
              <div className="flex gap-1.5">
                <Button size="sm" onClick={() => openLineage(t.model)}>
                  Lineage
                </Button>
                {canEdit ? (
                  <Button
                    size="sm"
                    loading={act.isPending}
                    onClick={() =>
                      act.mutate(
                        { action: "rerun", test: t.name, env },
                        {
                          onSuccess: (r) => {
                            if (r.run) {
                              toast.success(
                                `Queued #${r.run.number} · dbt test --select ${t.name}`,
                              );
                              onRun(r.run.id);
                            }
                          },
                        },
                      )
                    }
                  >
                    Re-run this test
                  </Button>
                ) : null}
              </div>
            </section>
            <section className="flex flex-col gap-2">
              <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                Config
              </h4>
              {data.config.length ? (
                <dl className="grid grid-cols-[90px_1fr] gap-y-1 text-sm">
                  {data.config.map((c) => (
                    <div key={c.key} className="contents">
                      <dt className="text-fg-muted">{c.key}</dt>
                      <dd className="font-mono text-xs">{c.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <span className="text-xs text-fg-subtle">No config recorded.</span>
              )}
            </section>
            <section className="flex flex-col gap-2">
              <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                Recent results
              </h4>
              <ul className="flex flex-col gap-1 text-sm">
                {data.recent.map((r) => (
                  <li key={r.run}>
                    <button
                      type="button"
                      onClick={() => onRun(r.runId)}
                      className="flex items-center gap-2 hover:text-accent"
                    >
                      <StatusDot
                        status={r.result === "fail" ? "err" : r.result === "warn" ? "warn" : "ok"}
                      />
                      <span className="font-mono text-xs">{r.run}</span>
                      <span className="font-mono text-xs uppercase">{r.result}</span>
                      <span className="text-xs text-fg-subtle">{r.when}</span>
                    </button>
                  </li>
                ))}
                {data.recent.length === 0 ? (
                  <li className="text-xs text-fg-subtle">No run has reported this test yet.</li>
                ) : null}
              </ul>
            </section>
          </div>
        )}
      </td>
    </tr>
  );
}

function CoverageTab({
  data,
}: {
  data: Pick<TestsPageData, "uncovered" | "covered" | "modelsTotal">;
}) {
  const pct = data.modelsTotal ? Math.round((data.covered / data.modelsTotal) * 100) : 0;
  return (
    <>
      <Toolbar>
        <span className="text-sm">
          {data.covered} of {data.modelsTotal} models have at least one test
        </span>
        <span className="h-1.5 w-[200px] overflow-hidden rounded-pill bg-surface-inset">
          <span className="block h-full bg-chart-1" style={{ width: `${pct}%` }} />
        </span>
        <span className="font-mono text-xs text-fg-subtle">{pct}%</span>
      </Toolbar>
      {data.uncovered.length === 0 ? (
        <EmptyState title="Every model has at least one test. Nice." />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Model without tests</TableHead>
              <TableHead className="w-[140px]">Folder</TableHead>
              <TableHead className="w-[130px]">Downstream</TableHead>
              <TableHead>Suggested tests to add in your repository</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.uncovered.map((u) => (
              <TableRow key={u.model}>
                <TableCell>
                  <span className="flex flex-col">
                    <span className="font-mono text-sm font-medium">{u.model}</span>
                    <span className="text-xs text-fg-subtle">{u.materialization}</span>
                  </span>
                </TableCell>
                <TableCell mono muted>
                  {u.folder}
                </TableCell>
                <TableCell>
                  <span className="font-mono text-sm">{u.downstream}</span>{" "}
                  {u.downstream >= 5 ? (
                    <span className="text-xs text-warn-fg">high impact</span>
                  ) : u.downstream === 0 ? (
                    <span className="text-xs text-fg-subtle">leaf</span>
                  ) : null}
                </TableCell>
                <TableCell>
                  <span className="flex flex-wrap gap-1">
                    {u.suggested.map((s) => (
                      <span
                        key={s}
                        className="rounded-sm bg-surface-inset px-1.5 py-0.5 font-mono text-xs text-fg-muted"
                      >
                        {s}
                      </span>
                    ))}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
