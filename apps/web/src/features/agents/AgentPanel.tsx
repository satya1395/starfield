import { type ProjectTokenScope, TOKEN_SCOPE_LABELS } from "@starfield/contracts";
import {
  Button,
  DrawerContent,
  Spinner,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useProjectNav } from "@/features/shell/useProjectNav";
import { agentDetailQuery, useProjectSettingsAction } from "@/lib/api/queries";
import { metricLabel, metricStatus } from "@/lib/status";
import { Answer, Asked, askedAt, shortDate } from "./AgentsPage";
import { CLIENT_LABEL } from "./connect";

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex min-w-[110px] flex-1 flex-col rounded-md bg-surface-subtle px-3.5 py-3">
      <span className="text-xl font-semibold tabular-nums">{value}</span>
      <span className="text-xs text-fg-muted">{label}</span>
    </div>
  );
}

/** "metrics, models and lineage, and runs and tests": what a token's scopes let it read. */
export function readsList(scopes: ProjectTokenScope[]) {
  const words = scopes.map((x) => TOKEN_SCOPE_LABELS[x].toLowerCase());
  return words.length < 2
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")}${words.length > 2 ? "," : ""} and ${words.at(-1)}`;
}

/** One agent: who connected it, the metrics it reads with their health now, its latest questions. */
export function AgentPanel({
  workspace,
  project,
  agent,
  onRevoked,
}: {
  workspace: string;
  project: string;
  agent: string;
  onRevoked: () => void;
}) {
  const { data, isError } = useQuery(agentDetailQuery(workspace, project, agent));
  const act = useProjectSettingsAction(workspace, project);
  const go = useProjectNav(workspace, project);
  const [confirm, setConfirm] = useState(false);
  if (!data)
    return (
      <DrawerContent title="Agent" width={520}>
        {isError ? (
          <p className="text-sm text-fg-muted">
            This agent could not be loaded. It may be revoked.
          </p>
        ) : (
          <Spinner />
        )}
      </DrawerContent>
    );
  const a = data.agent;
  const metrics = new Set(data.metrics.map((m) => m.name)).size;
  return (
    <DrawerContent
      title={a.name}
      width={520}
      footer={
        confirm ? (
          <>
            <span className="flex-1 text-sm">
              Revoke {a.name}? It stops working on its next question.
            </span>
            <Button size="md" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button
              size="md"
              variant="danger"
              loading={act.isPending}
              onClick={() =>
                act.mutate(
                  { action: "revoke_token", tokenId: a.id },
                  {
                    onSuccess: () => {
                      toast(`Revoked ${a.name}`);
                      onRevoked();
                    },
                    onError: (e) => toast.error(e.message),
                  },
                )
              }
            >
              Revoke
            </Button>
          </>
        ) : (
          <>
            <Button size="md" variant="danger" onClick={() => setConfirm(true)}>
              <Trash2 className="size-3.5" aria-hidden /> Revoke
            </Button>
            <span className="flex-1" />
            <span className="text-xs text-fg-subtle">It stops working on its next question.</span>
          </>
        )
      }
    >
      <div className="flex flex-col gap-5">
        <div className="-mt-1 flex flex-col gap-0.5">
          <span className="text-fg-muted">
            {a.client ? CLIENT_LABEL[a.client] : "Agent"}
            {a.createdBy ? `, connected by ${a.createdBy.split(" ")[0]}` : ""} on{" "}
            {shortDate(a.createdAt)}
          </span>
          <span className="text-xs text-fg-subtle">
            Token <span className="font-mono">{a.prefix}</span>
            {a.expiresAt ? ` · expires ${shortDate(a.expiresAt)}` : ""}
          </span>
          <span className="text-xs text-fg-subtle">Reads {readsList(a.scopes)}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Stat value={a.questions} label="questions, 7 days" />
          <Stat value={metrics} label="metrics" />
          <Stat value={a.warned} label="with a warning" />
        </div>
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Metrics it asks about</h3>
          {data.metrics.length === 0 ? (
            <p className="text-sm text-fg-muted">It has not read a metric in the last 7 days.</p>
          ) : (
            <div className="overflow-hidden rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Metric</TableHead>
                    <TableHead className="w-[70px] text-right">Asked</TableHead>
                    <TableHead className="w-[150px]">Health now</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.metrics.map((m) => (
                    <TableRow key={`${m.environmentSlug}:${m.name}`}>
                      <TableCell>
                        <Button
                          variant="link"
                          size="sm"
                          className="font-mono"
                          onClick={() =>
                            go("metrics", { env: m.environmentSlug, search: { metric: m.name } })
                          }
                        >
                          {m.name}
                        </Button>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{m.asked}</TableCell>
                      <TableCell>
                        {m.health ? (
                          <StatusBadge status={metricStatus[m.health]}>
                            {metricLabel[m.health]}
                          </StatusBadge>
                        ) : (
                          <span className="text-fg-subtle">Not defined now</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">Latest questions</h3>
          {data.questions.length === 0 ? (
            <p className="text-sm text-fg-muted">Waiting for its first question.</p>
          ) : (
            <div className="overflow-hidden rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[96px]">When</TableHead>
                    <TableHead>Asked</TableHead>
                    <TableHead className="w-[160px]">Answer</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.questions.map((q) => (
                    <TableRow key={q.id}>
                      <TableCell
                        className="whitespace-nowrap tabular-nums"
                        title={new Date(q.at).toLocaleString()}
                      >
                        {askedAt(q.at)}
                      </TableCell>
                      <TableCell>
                        <span className="flex flex-col">
                          <Asked q={q} />
                          {q.environment ? (
                            <span className="text-xs text-fg-subtle">{q.environment}</span>
                          ) : null}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Answer q={q} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      </div>
    </DrawerContent>
  );
}
