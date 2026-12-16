import type { HomeSummary } from "@starfield/contracts";
import {
  Button,
  Card,
  CronChip,
  StatusDot,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@starfield/ui";
import type { ProjectNav } from "@/features/shell/useProjectNav";

/** Failing tests as a table (board): test · model · failing rows · since, with Lineage and Query. */
export function FailingTests({
  tests,
  since,
  go,
  onRerunFailed,
}: {
  tests: HomeSummary["failingTests"];
  since: HomeSummary["failingSince"];
  go: ProjectNav;
  onRerunFailed?: () => void;
}) {
  return (
    <Card
      title="Failing tests"
      meta={
        since ? (
          <span className="text-xs">
            from{" "}
            <button
              type="button"
              className="font-mono hover:underline"
              onClick={() => go(`runs/${since.runId}`)}
            >
              {since.label}
            </button>
          </span>
        ) : null
      }
      actions={
        tests.length ? (
          <Button variant="link" size="sm" onClick={onRerunFailed ?? (() => go("tests"))}>
            Re-run failed only
          </Button>
        ) : (
          <Button variant="link" size="sm" onClick={() => go("tests")}>
            All tests
          </Button>
        )
      }
      bodyClassName="p-0"
    >
      {tests.length === 0 ? (
        <p className="px-4 py-5 text-center text-fg-subtle">All tests passing.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Test</TableHead>
              <TableHead>Model</TableHead>
              <TableHead className="w-[100px]">Failing rows</TableHead>
              <TableHead className="w-[90px]">Since</TableHead>
              <TableHead className="w-[130px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tests.map((t) => (
              <TableRow key={t.name}>
                <TableCell>
                  <span className="flex items-center gap-2">
                    <StatusDot status="err" />
                    <span className="truncate font-mono text-sm">{t.name}</span>
                  </span>
                </TableCell>
                <TableCell mono muted>
                  {t.model}
                </TableCell>
                <TableCell mono>{t.rows.toLocaleString()}</TableCell>
                <TableCell muted>{since?.when ?? since?.label ?? "—"}</TableCell>
                <TableCell className="text-right">
                  <span className="inline-flex gap-1.5">
                    <Button size="sm" onClick={() => go("lineage", { search: { model: t.model } })}>
                      Lineage
                    </Button>
                    <Button size="sm" onClick={() => go("tests")}>
                      Query
                    </Button>
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

/** Name over its cron; next fire time over the clock; the CI job in the footer (board). */
export function Scheduled({
  jobs,
  ci,
  go,
}: {
  jobs: HomeSummary["scheduled"];
  ci: HomeSummary["ci"];
  go: ProjectNav;
}) {
  return (
    <Card
      title="Scheduled"
      actions={
        <Button variant="link" size="sm" onClick={() => go("jobs", { search: { mode: "new" } })}>
          + New job
        </Button>
      }
      bodyClassName="p-0"
      footer={
        ci ? (
          <>
            <StatusDot status="ok" />
            <span>
              CI on pull requests to <span className="font-mono text-xs">{ci.branch}</span> ·{" "}
              {ci.label}
            </span>
          </>
        ) : undefined
      }
    >
      <ul className="divide-y divide-border-subtle">
        {jobs.length === 0 ? (
          <li className="px-4 py-5 text-center text-fg-subtle">No scheduled jobs.</li>
        ) : null}
        {jobs.map((j) => (
          <li key={j.id}>
            <button
              type="button"
              onClick={() => go(`jobs/${j.id}`)}
              className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-hover"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-mono text-sm font-medium">{j.name}</span>
                {j.cron ? (
                  j.cron.startsWith("webhook") ? (
                    <span className="font-mono text-xs text-fg-subtle">{j.cron}</span>
                  ) : (
                    <CronChip expr={j.cron} />
                  )
                ) : null}
              </span>
              <span className="flex flex-col items-end">
                <span className="text-sm font-semibold">{j.next}</span>
                {j.at ? <span className="text-xs text-fg-subtle">{j.at}</span> : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
