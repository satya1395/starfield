import type { RunRow } from "@starfield/contracts";
import {
  Badge,
  Button,
  Card,
  cn,
  SegmentedControl,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableCellStack,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
} from "@starfield/ui";
import { useState } from "react";
import { runLabel, runStatus } from "@/lib/status";

type Filter = "all" | "failed" | "scheduled" | "ci";

const matches = (r: RunRow, f: Filter) =>
  f === "all" ? true : f === "failed" ? r.status === "failed" : r.kind === f;

/** The runs before the last one (board: segmented filter in the header, two-line status, Logs). */
export function RecentRuns({ runs, go }: { runs: RunRow[]; go: (to: string) => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const rows = runs.filter((r) => matches(r, filter));
  return (
    <Card
      // The latest run is owned by the "Last run" tile above; this table lists what came before it.
      title="Earlier runs"
      meta={<span className="text-xs text-fg-subtle">before the last run · {runs.length}</span>}
      actions={
        <>
          <SegmentedControl<Filter>
            aria-label="Filter runs"
            value={filter}
            onValueChange={setFilter}
            options={[
              { value: "all", label: "All" },
              { value: "failed", label: "Failed" },
              { value: "scheduled", label: "Scheduled" },
              { value: "ci", label: "CI" },
            ]}
          />
          <Button variant="link" size="sm" onClick={() => go("runs")}>
            Run history
          </Button>
        </>
      }
      bodyClassName="p-0"
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[52px]">Run</TableHead>
            <TableHead>Job</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="w-[64px]">Duration</TableHead>
            <TableHead className="w-[110px]">Started</TableHead>
            <TableHead className="w-[52px]" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? <TableEmpty colSpan={6}>No runs match this tab.</TableEmpty> : null}
          {rows.map((r) => (
            <TableRow
              key={r.id}
              clickable
              tabIndex={0}
              onClick={() => go(`runs/${r.id}`)}
              onKeyDown={(e) => {
                if (e.key === "Enter") go(`runs/${r.id}`);
              }}
            >
              <TableCell mono muted>
                #{r.number}
              </TableCell>
              <TableCell>
                <TableCellStack
                  primary={
                    <span className="flex items-center gap-1.5">
                      {r.job}
                      {r.overridden ? <Badge tone="accent">Overridden</Badge> : null}
                    </span>
                  }
                  secondary={r.trigger}
                  mono
                />
              </TableCell>
              <TableCell>
                <span className="flex flex-col">
                  <StatusText status={runStatus[r.status]}>{runLabel[r.status]}</StatusText>
                  <span
                    className={cn(
                      "text-xs",
                      r.status === "failed" ? "text-err-fg" : "text-fg-subtle",
                    )}
                  >
                    {r.result}
                  </span>
                </span>
              </TableCell>
              <TableCell mono>{r.duration ?? "—"}</TableCell>
              <TableCell muted>{r.when}</TableCell>
              <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                <Button size="sm" onClick={() => go(`runs/${r.id}`)}>
                  Logs
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}
