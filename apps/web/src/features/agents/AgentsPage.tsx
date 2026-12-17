import type { AgentOutcome, AgentQuestion } from "@starfield/contracts";
import {
  Button,
  Card,
  Drawer,
  PageHeader,
  type Status,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from "@starfield/ui";
import { useIsMutating, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Copy, Plug, Plus } from "lucide-react";
import { agentsQuery, settingsActionKey } from "@/lib/api/queries";
import { relativeTime } from "@/lib/github";
import { metricLabel, metricStatus } from "@/lib/status";
import { AgentPanel } from "./AgentPanel";
import { HeldBack, RuleCard, RuleDrawer } from "./AgentRule";
import { ConnectAgent } from "./ConnectAgent";
import { CLIENT_LABEL, mcpUrl } from "./connect";

/** "14:32" today, "13 Dec" before. */
export const askedAt = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

export const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

const mono = (s: string) => <span className="font-mono text-xs">{s}</span>;

/** What a question asked, in words: "Read gross_sales", "Lineage of orders", "Failing tests". */
export function Asked({ q }: { q: AgentQuestion }) {
  const about = q.metric ?? q.subject;
  switch (q.tool) {
    case "list_metrics":
      return <span>Listed metrics</span>;
    case "read_metric":
      return about ? <span>Read {mono(about)}</span> : mono(q.tool);
    case "metric_sql":
      return about ? <span>SQL for {mono(about)}</span> : mono(q.tool);
    case "search_models":
      return about ? <span>Searched models for “{about}”</span> : <span>Listed models</span>;
    case "read_model":
      return about ? <span>Read model {mono(about)}</span> : mono(q.tool);
    case "lineage":
      return about ? <span>Lineage of {mono(about)}</span> : mono(q.tool);
    case "run_status":
      return <span>Run status{about ? ` ${about}` : ""}</span>;
    case "failing_tests":
      return <span>Failing tests</span>;
    default:
      return mono(q.tool);
  }
}

const outcomeStatus: Record<AgentOutcome, Status> = {
  ...metricStatus,
  listed: "neutral",
  no_metric: "neutral",
  not_found: "neutral",
  error: "err",
};

/** What it was told: a metric's health, the list's count, or why the call failed. */
export function Answer({ q }: { q: AgentQuestion }) {
  if (q.outcome === "listed") return <span className="text-fg-muted">{q.detail}</span>;
  if (q.outcome === "no_metric") return <StatusBadge status="neutral">No such metric</StatusBadge>;
  if (q.outcome === "not_found") return <StatusBadge status="neutral">Not found</StatusBadge>;
  if (q.outcome === "error")
    return (
      <span className="flex flex-col gap-0.5">
        <StatusBadge status="err">Error</StatusBadge>
        {q.detail ? <span className="text-xs text-fg-subtle">{q.detail}</span> : null}
      </span>
    );
  const badge = (
    <StatusBadge status={outcomeStatus[q.outcome]}>{metricLabel[q.outcome]}</StatusBadge>
  );
  return q.held ? (
    <span className="flex flex-wrap items-center gap-1.5">
      {badge}
      <HeldBack />
    </span>
  ) : (
    badge
  );
}

export function AgentsPage({
  workspace,
  project,
  agent,
  connect,
  rule,
  onSearch,
}: {
  workspace: string;
  project: string;
  agent: string | null;
  connect: boolean;
  /** The drawer that changes what agents get for metrics that are not healthy. */
  rule: boolean;
  onSearch: (patch: { agent?: string | null; connect?: boolean; rule?: boolean }) => void;
}) {
  const { data } = useSuspenseQuery(agentsQuery(workspace, project));
  const creating = useIsMutating({ mutationKey: settingsActionKey(workspace, project) }) > 0;
  const navigate = useNavigate();
  // Every call is in the workspace audit log under its token's name ("API token …").
  const openAudit = () =>
    navigate({
      to: "/w/$workspace/$section",
      params: { workspace, section: "audit" },
      search: { actor: "API token" },
    });
  const connectButton = (
    <Button variant="primary" onClick={() => onSearch({ connect: true })}>
      <Plus className="size-3.5" aria-hidden /> Connect an agent
    </Button>
  );
  const intro = (
    <p className="max-w-[720px] text-md text-fg-muted">
      Claude Code, Cursor or your own agent can read this project's metrics and whether each one can
      be trusted right now. Every question an agent asks is listed here.
    </p>
  );
  const drawers = (
    <>
      {/* Not while its token is being created: closing then would lose a token never shown. */}
      <Drawer open={connect} onOpenChange={(o) => !o && !creating && onSearch({ connect: false })}>
        {connect ? (
          <ConnectAgent
            workspace={workspace}
            project={project}
            onDone={() => onSearch({ connect: false })}
          />
        ) : null}
      </Drawer>
      <Drawer open={agent !== null} onOpenChange={(o) => !o && onSearch({ agent: null })}>
        {agent !== null ? (
          <AgentPanel
            workspace={workspace}
            project={project}
            agent={agent}
            onRevoked={() => onSearch({ agent: null })}
          />
        ) : null}
      </Drawer>
      <Drawer open={rule} onOpenChange={(o) => !o && onSearch({ rule: false })}>
        {rule ? (
          <RuleDrawer
            workspace={workspace}
            project={project}
            rule={data.rule}
            onDone={() => onSearch({ rule: false })}
          />
        ) : null}
      </Drawer>
    </>
  );

  if (data.agents.length === 0 && data.recent.length === 0)
    return (
      <>
        <PageHeader title="Agents" />
        {intro}
        <section className="flex flex-wrap items-start gap-6 rounded-lg border border-border bg-surface-subtle p-6">
          <div className="flex min-w-[320px] flex-1 flex-col gap-5">
            <div className="flex flex-col gap-1">
              <h2 className="text-lg font-semibold">No agent is connected yet</h2>
              <p className="text-md text-fg-muted">
                Connect one, and before it quotes a number it will know whether that number is
                current.
              </p>
            </div>
            <ol className="flex flex-col gap-3.5">
              {[
                [
                  "Name it and pick where it runs",
                  "Claude Code, Cursor, or any client that speaks MCP.",
                ],
                ["Paste one command", "The token is shown once and only lets it read metrics."],
                ["Ask it about a number", "It checks the metric's health before it answers."],
              ].map(([title, sub], i) => (
                <li key={title} className="flex items-start gap-3">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-inset text-xs font-semibold">
                    {i + 1}
                  </span>
                  <span className="flex flex-col">
                    <span className="font-medium">{title}</span>
                    <span className="text-xs text-fg-muted">{sub}</span>
                  </span>
                </li>
              ))}
            </ol>
            <div>{connectButton}</div>
          </div>
          <div className="flex min-w-[320px] flex-1 flex-col gap-2.5 rounded-md border border-border bg-surface p-5">
            <span className="text-xs font-medium tracking-wide text-fg-subtle uppercase">
              What an agent gets back
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">Gross sales</span>
              <span className="font-mono text-xs">gross_sales</span>
              <StatusBadge status="warn">Old data</StatusBadge>
            </div>
            <p className="text-md">
              “Do not present this as current. It is only true up to run #4808 because{" "}
              <span className="font-mono text-xs">unique_stg_payments_payment_id</span> failed on
              214 rows.”
            </p>
            <p className="text-xs text-fg-muted">
              With the metric's formula, its owner, the models it is built on and a link to its
              page.
            </p>
          </div>
        </section>
        {drawers}
      </>
    );

  return (
    <>
      <PageHeader title="Agents" actions={connectButton} />
      {intro}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-border bg-surface px-4 py-3">
        <span className="flex items-center gap-2 text-fg-muted">
          <Plug className="size-4" aria-hidden />
          MCP server
        </span>
        <code className="rounded-sm border border-border bg-surface-subtle px-2 py-0.5 font-mono text-xs">
          {mcpUrl()}
        </code>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            void navigator.clipboard.writeText(mcpUrl());
            toast.info("Address copied");
          }}
        >
          <Copy className="size-3.5" aria-hidden /> Copy
        </Button>
        <span className="flex-1" />
        <span className="text-xs text-fg-subtle">
          Tools: <span className="font-mono">list_metrics</span> ·{" "}
          <span className="font-mono">read_metric</span> ·{" "}
          <span className="font-mono">metric_sql</span>
        </span>
      </div>
      <RuleCard rule={data.rule} onChange={() => onSearch({ rule: true })} />
      <Card title="Connected agents" meta={data.agents.length || null}>
        {data.agents.length === 0 ? (
          <p className="px-4 py-3 text-sm text-fg-muted">
            No agent is connected now. The questions below are from agents that were revoked.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Agent</TableHead>
                <TableHead className="w-[170px]">Last question</TableHead>
                <TableHead className="w-[150px] text-right">Questions, 7 days</TableHead>
                <TableHead className="w-[190px] text-right">Answers with a warning</TableHead>
                <TableHead className="w-[150px]">Expires</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.agents.map((a) => {
                const days = a.expiresAt
                  ? Math.ceil((new Date(a.expiresAt).getTime() - Date.now()) / 86_400_000)
                  : null;
                return (
                  <TableRow
                    key={a.id}
                    clickable
                    selected={agent === a.id}
                    onClick={() => onSearch({ agent: a.id })}
                  >
                    <TableCell>
                      <span className="flex flex-col">
                        <span className="font-medium">{a.name}</span>
                        <span className="text-xs text-fg-subtle">
                          <span className="font-mono">{a.prefix}</span>
                          {a.client ? ` · ${CLIENT_LABEL[a.client]}` : ""}
                          {a.createdBy ? `, by ${a.createdBy.split(" ")[0]}` : ""}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      {a.lastQuestionAt ? (
                        relativeTime(a.lastQuestionAt)
                      ) : (
                        <span className="whitespace-nowrap text-fg-subtle">
                          Waiting for its first question
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{a.questions}</TableCell>
                    <TableCell className="text-right tabular-nums">{a.warned}</TableCell>
                    <TableCell>
                      {a.expiresAt ? (
                        <span className="flex flex-col">
                          <span>{shortDate(a.expiresAt)}</span>
                          {days !== null && days <= 30 ? (
                            <span className="text-xs text-warn-fg">
                              {days <= 0 ? "expired" : `in ${days} days`}
                            </span>
                          ) : null}
                        </span>
                      ) : (
                        "never"
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
      <Card
        title="Recent questions"
        actions={
          <Button variant="link" size="sm" onClick={openAudit}>
            Earlier ones are in the audit log
          </Button>
        }
      >
        {data.recent.length === 0 ? (
          <p className="px-4 py-3 text-sm text-fg-muted">No agent has asked anything yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[110px]">When</TableHead>
                <TableHead className="w-[200px]">Agent</TableHead>
                <TableHead>Asked</TableHead>
                <TableHead className="w-[150px]">Environment</TableHead>
                <TableHead className="w-[240px]">Answer</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.recent.map((q) => (
                <TableRow key={q.id}>
                  <TableCell className="tabular-nums" title={new Date(q.at).toLocaleString()}>
                    {askedAt(q.at)}
                  </TableCell>
                  <TableCell>
                    {q.agentId ? (
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() => onSearch({ agent: q.agentId })}
                      >
                        {q.agentName}
                      </Button>
                    ) : (
                      <span className="text-fg-muted">{q.agentName} (revoked)</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Asked q={q} />
                  </TableCell>
                  <TableCell>{q.environment ?? "—"}</TableCell>
                  <TableCell>
                    <Answer q={q} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      {drawers}
    </>
  );
}
