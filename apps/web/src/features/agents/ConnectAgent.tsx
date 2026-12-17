import {
  AGENT_CLIENTS,
  type AgentClient,
  BASE_TOKEN_SCOPE,
  PROJECT_TOKEN_SCOPES,
  type ProjectTokenScope,
  TOKEN_EXPIRY_DAYS,
  TOKEN_SCOPE_LABELS,
} from "@starfield/contracts";
import { Button, Checkbox, Chip, DrawerContent, Field, Input, toast } from "@starfield/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Code2, Copy, MousePointer2, SquareTerminal } from "lucide-react";
import { useEffect, useState } from "react";
import { agentDetailQuery, agentsQuery, useProjectSettingsAction } from "@/lib/api/queries";
import { Answer, Asked } from "./AgentsPage";
import { CLIENT_LABEL, connectInstructions } from "./connect";

const CLIENT_HINT: Record<AgentClient, string> = {
  claude_code: "One command in your terminal.",
  cursor: "A few lines in mcp.json.",
  other: "The server URL and a header.",
};
const CLIENT_ICON = { claude_code: SquareTerminal, cursor: MousePointer2, other: Code2 };

/** What each scope lets the agent read, in a line under its name. */
const SCOPE_HINT: Record<ProjectTokenScope, string> = {
  "metrics:read": "Their definitions and whether each can be trusted right now. Always on.",
  "models:read": "Each model's columns and tests, and what it is built from.",
  "runs:read": "Recent runs, what failed in them, and the tests failing now.",
};

type Connected = { token: string; tokenId: string | null; client: AgentClient; name: string };

/**
 * Connect an agent: a token with metrics:read and any other scopes ticked (the create_token
 * settings action, admin only), then the
 * one thing to paste for its client, with the token in it. The token is shown only here, and this
 * screen waits for the agent's first question so you know it works.
 */
export function ConnectAgent({
  workspace,
  project,
  onDone,
}: {
  workspace: string;
  project: string;
  onDone: () => void;
}) {
  const act = useProjectSettingsAction(workspace, project);
  const [name, setName] = useState("");
  const [client, setClient] = useState<AgentClient>("claude_code");
  const [days, setDays] = useState<number>(90);
  const [scopes, setScopes] = useState<Set<ProjectTokenScope>>(() => new Set(PROJECT_TOKEN_SCOPES));
  const [done, setDone] = useState<Connected | null>(null);

  // One drawer throughout: once connected, only its body and footer change.
  return (
    <DrawerContent
      title="Connect an agent"
      width={480}
      footer={
        done ? (
          <>
            <span className="flex-1" />
            <Button size="md" variant="primary" onClick={onDone}>
              Done
            </Button>
          </>
        ) : (
          <>
            <span className="flex-1" />
            <Button size="md" disabled={act.isPending} onClick={onDone}>
              Cancel
            </Button>
            <Button
              size="md"
              variant="primary"
              disabled={!name.trim()}
              loading={act.isPending}
              onClick={() =>
                act.mutate(
                  {
                    action: "create_token",
                    tokenName: name.trim(),
                    tokenScope: PROJECT_TOKEN_SCOPES.filter((x) => scopes.has(x)).join(" "),
                    tokenExpiryDays: days,
                    tokenClient: client,
                  },
                  {
                    onSuccess: (r) =>
                      r.token
                        ? setDone({ token: r.token, tokenId: r.tokenId ?? null, client, name })
                        : toast.error("No token came back"),
                    onError: (e) => toast.error(e.message),
                  },
                )
              }
            >
              Connect
            </Button>
          </>
        )
      }
    >
      {done ? (
        <Waiting workspace={workspace} project={project} done={done} />
      ) : (
        <div className="flex flex-col gap-5">
          <Field label="Name" hint="Shown on this page and in the audit log." required>
            {({ id }) => (
              <Input
                id={id}
                value={name}
                placeholder="e.g. Claude Code"
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-semibold">Where will it run?</legend>
            {AGENT_CLIENTS.map((c) => {
              const Icon = CLIENT_ICON[c];
              const on = client === c;
              return (
                <button
                  key={c}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setClient(c)}
                  className={`flex items-start gap-2.5 rounded-md border px-3 py-2.5 text-left ${
                    on
                      ? "border-accent bg-accent-subtle"
                      : "border-border bg-surface hover:bg-hover"
                  }`}
                >
                  <Icon className="mt-0.5 size-4 text-fg-muted" aria-hidden />
                  <span className="flex flex-col">
                    <span className="font-medium">{CLIENT_LABEL[c]}</span>
                    <span className="text-xs text-fg-muted">{CLIENT_HINT[c]}</span>
                  </span>
                </button>
              );
            })}
          </fieldset>
          <Field label="Expires in">
            {() => (
              <div className="flex gap-1.5">
                {TOKEN_EXPIRY_DAYS.map((d) => (
                  <Chip key={d} selected={days === d} onClick={() => setDays(d)}>
                    {d} days
                  </Chip>
                ))}
              </div>
            )}
          </Field>
          <fieldset className="flex flex-col gap-2.5">
            <legend className="mb-2 text-sm font-semibold">What it can read</legend>
            {PROJECT_TOKEN_SCOPES.map((x) => (
              <label key={x} className="flex items-start gap-2.5">
                <Checkbox
                  className="mt-0.5"
                  checked={scopes.has(x)}
                  disabled={x === BASE_TOKEN_SCOPE}
                  onCheckedChange={(on) => {
                    const next = new Set(scopes);
                    if (on) next.add(x);
                    else next.delete(x);
                    setScopes(next);
                  }}
                />
                <span className="flex flex-col">
                  <span className="font-medium">{TOKEN_SCOPE_LABELS[x]}</span>
                  <span className="text-xs text-fg-muted">{SCOPE_HINT[x]}</span>
                </span>
              </label>
            ))}
            <span className="text-xs text-fg-subtle">
              In every environment of this project. It cannot start runs, change anything, read rows
              from the warehouse or read other projects.
            </span>
          </fieldset>
        </div>
      )}
    </DrawerContent>
  );
}

function Waiting({
  workspace,
  project,
  done,
}: {
  workspace: string;
  project: string;
  done: Connected;
}) {
  const qc = useQueryClient();
  const how = connectInstructions(done.client, done.token);
  const { data, isError } = useQuery(agentDetailQuery(workspace, project, done.tokenId, true));
  const first = data?.questions.at(-1);
  // Its first question: the list behind this drawer gets it too.
  useEffect(() => {
    if (first) void qc.invalidateQueries({ queryKey: agentsQuery(workspace, project).queryKey });
  }, [first, qc, workspace, project]);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-2.5">
        <Check className="size-4 text-ok-fg" aria-hidden />
        <span className="font-semibold">{done.name} can connect</span>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold">{how.label}</span>
        <span className="text-xs text-fg-muted">
          It holds the token, which is shown only now. Copy it before you close this.
        </span>
        <pre className="whitespace-pre-wrap break-all rounded-md bg-[#0e1116] px-3.5 py-3 font-mono text-xs leading-5 text-[#e8ecf2]">
          {how.code}
        </pre>
        <div>
          <Button
            size="md"
            onClick={() => {
              void navigator.clipboard.writeText(how.code);
              toast.info("Copied");
            }}
          >
            <Copy className="size-3.5" aria-hidden /> {how.copy}
          </Button>
        </div>
      </div>
      {isError && !first ? (
        <div className="flex flex-col gap-1 rounded-md border border-border px-3.5 py-3">
          <span className="font-medium">This agent can no longer be found</span>
          <span className="text-sm text-fg-muted">
            Its token was revoked, or this page lost touch with the server. Check the list behind
            this drawer.
          </span>
        </div>
      ) : first ? (
        <div className="flex flex-col gap-2 rounded-md border border-ok-border bg-ok-subtle px-3.5 py-3">
          <span className="flex items-center gap-2 font-medium">
            <Check className="size-4 text-ok-fg" aria-hidden /> Connected: it asked its first
            question
          </span>
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <Asked q={first} />
            {first.environment ? (
              <span className="text-fg-muted">in {first.environment}</span>
            ) : null}
            <Answer q={first} />
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-md border border-dashed border-border-strong px-3.5 py-3">
          <span className="flex items-center gap-2.5 font-medium">
            <span
              className="size-3.5 animate-spin rounded-full border-2 border-border-strong border-t-fg motion-reduce:animate-none"
              aria-hidden
            />
            Waiting for its first question
          </span>
          <span className="text-sm text-fg-muted">{how.ask} This changes as soon as it asks.</span>
        </div>
      )}
    </div>
  );
}
