import type { AuditEvent, AuditQuery } from "@starfield/contracts";
import {
  Button,
  Card,
  Chip,
  cn,
  EmptyState,
  PageHeader,
  SearchInput,
  SegmentedControl,
  SwitchRow,
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  Toolbar,
} from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Avatar } from "@/features/shared/Avatar";
import { auditQuery, useWorkspaceSettingsAction } from "@/lib/api/queries";

const tagTone: Record<AuditEvent["tag"], string> = {
  RUN: "bg-accent-subtle text-accent-fg",
  REPO: "bg-surface-inset text-fg-muted",
  JOB: "bg-ok-subtle text-ok-fg",
  ACCESS: "bg-warn-subtle text-warn-fg",
  ALERT: "bg-err-subtle text-err-fg",
  CONNECTION: "bg-chart-seq-100 text-accent-fg",
  CHANNEL: "bg-chart-seq-100 text-accent-fg",
  SETTINGS: "bg-surface-inset text-fg-muted",
  TOKEN: "bg-warn-subtle text-warn-fg",
  AGENT: "bg-accent-subtle text-accent-fg",
  SUPPORT: "bg-surface-inset text-fg-muted",
};
const typeChips = [
  ["all", "All"],
  ["RUN", "Runs"],
  ["JOB", "Jobs"],
  ["ACCESS", "Access"],
  ["CONNECTION", "Connections"],
  ["CHANNEL", "Channels"],
  ["SETTINGS", "Settings"],
  ["TOKEN", "Tokens"],
  ["AGENT", "Agents"],
] as const;
const PAGE_SIZE = 50;

export function WorkspaceAuditPage({ workspace, actor }: { workspace: string; actor?: string }) {
  const [q, setQ] = useState(actor ?? "");
  const [type, setType] = useState<string>("all");
  const [range, setRange] = useState<AuditQuery["range"]>("30d");
  const [page, setPage] = useState(1);
  const reset = () => setPage(1);

  // Debounce the search box before it hits the server, like RunsPage.
  const [needle, setNeedle] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setNeedle(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  const { data } = useSuspenseQuery(
    auditQuery(workspace, {
      q: needle,
      tag: type as AuditQuery["tag"],
      range,
      page,
      pageSize: PAGE_SIZE,
    }),
  );
  const act = useWorkspaceSettingsAction(workspace);
  const rows = data.events;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const to = Math.min(data.total, data.page * data.pageSize);
  return (
    <>
      <PageHeader
        title="Audit log"
        meta={
          <span className="text-fg-subtle">
            Every change to jobs, connections, access and settings
          </span>
        }
      />
      <Card>
        <Toolbar>
          <SearchInput
            value={q}
            onValueChange={(v) => {
              setQ(v);
              reset();
            }}
            placeholder="Filter by actor, action or target"
            aria-label="Filter events"
            className="w-[260px]"
          />
          <span className="flex gap-1">
            {typeChips.map(([v, label]) => (
              <Chip
                key={v}
                selected={type === v}
                onClick={() => {
                  setType(v);
                  reset();
                }}
              >
                {label}
              </Chip>
            ))}
          </span>
          <SegmentedControl
            aria-label="Range"
            value={range}
            onValueChange={(v) => {
              setRange(v as AuditQuery["range"]);
              reset();
            }}
            options={[
              { value: "24h", label: "24h" },
              { value: "7d", label: "7 days" },
              { value: "30d", label: "30 days" },
              { value: "1y", label: "1 year" },
            ]}
          />
          <span className="flex-1" />
        </Toolbar>
        {rows.length === 0 ? (
          <EmptyState title="No events match." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[130px]">When</TableHead>
                <TableHead className="w-[170px]">Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead className="w-[170px]">Project</TableHead>
                <TableHead className="w-[90px]">Source</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((e) => (
                <TableRow key={e.id}>
                  <TableCell muted>{e.when}</TableCell>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <Avatar initials={e.initials} name={e.actor} />
                      <span className="truncate">{e.actor}</span>
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <span
                        className={cn(
                          "rounded-xs px-1.5 font-mono text-2xs font-semibold",
                          tagTone[e.tag],
                        )}
                      >
                        {e.tag}
                      </span>
                      <span>{e.text}</span>
                    </span>
                  </TableCell>
                  <TableCell mono muted>
                    {e.project}
                  </TableCell>
                  <TableCell mono muted>
                    {e.source}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {rows.length > 0 ? (
          <TableFooter
            shown={to - from + 1}
            total={data.total}
            noun="events"
            pager={
              <>
                <Button size="sm" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>
                  Previous
                </Button>
                <Button
                  size="sm"
                  disabled={data.page >= pages}
                  onClick={() => setPage(data.page + 1)}
                >
                  Next
                </Button>
              </>
            }
          />
        ) : null}
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card
          title="Stream to your SIEM"
          meta={<span className="text-xs">every event, within 60s</span>}
        >
          {data.streams.map((s) => (
            <SwitchRow
              key={s.id}
              label={s.name}
              description={s.target}
              checked={s.enabled}
              onCheckedChange={() => act.mutate({ action: "toggle_stream", key: s.id })}
            />
          ))}
        </Card>
      </div>
    </>
  );
}
