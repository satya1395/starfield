import {
  AGENT_RULE_STATES,
  type AgentRule,
  type AgentRuleChoice,
  agentGuidance,
  heldBackGuidance,
  type MetricHealthState,
} from "@starfield/contracts";
import { Button, DrawerContent, SegmentedControl, StatusBadge, toast } from "@starfield/ui";
import { EyeOff, Pencil, Send } from "lucide-react";
import { useState } from "react";
import { useProjectSettingsAction } from "@/lib/api/queries";
import { metricLabel, metricStatus } from "@/lib/status";

/** A metric the project's rule keeps from agents: they get its name, state and reason only. */
export function HeldBack() {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-pill bg-surface-inset px-2 text-sm font-medium text-fg-muted">
      <EyeOff className="size-3" aria-hidden />
      Held back
    </span>
  );
}

function Sent({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-fg-muted">
      <Send className="size-3" aria-hidden />
      {label}
    </span>
  );
}

/** The rule at a glance on the Agents page: what agents get in each state. */
export function RuleCard({ rule, onChange }: { rule: AgentRule; onChange: () => void }) {
  const cells: { state: MetricHealthState; got: React.ReactNode }[] = [
    { state: "healthy", got: <Sent label="Sent" /> },
    ...AGENT_RULE_STATES.map((s) => ({
      state: s,
      got: rule[s] === "hold" ? <HeldBack /> : <Sent label="Sent with a warning" />,
    })),
  ];
  return (
    <section
      aria-labelledby="agent-rule"
      className="flex flex-col gap-3 rounded-md border border-border bg-surface px-4 py-4"
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="flex min-w-[320px] flex-1 flex-col gap-0.5">
          <h2 id="agent-rule" className="text-md font-semibold">
            When a metric is not healthy
          </h2>
          <p className="text-xs text-fg-muted">
            Every answer carries the metric's health and what to tell the agent's user. A held-back
            metric is still listed with its state and reason, but with no definition or figure to
            quote.
          </p>
        </div>
        <Button onClick={onChange}>
          <Pencil className="size-3.5" aria-hidden /> Change
        </Button>
      </div>
      <ul className="flex flex-wrap gap-2">
        {cells.map((c) => (
          <li
            key={c.state}
            className="flex min-w-[150px] flex-1 flex-col items-start gap-2 rounded-md bg-surface-subtle px-3.5 py-3"
          >
            <StatusBadge status={metricStatus[c.state]}>{metricLabel[c.state]}</StatusBadge>
            {c.got}
          </li>
        ))}
      </ul>
    </section>
  );
}

const WHAT: Record<(typeof AGENT_RULE_STATES)[number], string> = {
  test_warning: "The models built, and a test warned.",
  failed_test: "The models built, but rows failed an error-level test.",
  old_data: "A model it needs failed or was skipped, so it is true up to an earlier build.",
  broken: "It does not compile, or it has never had a good build.",
};

/** What an agent would be told, for an example metric in each state. */
const EXAMPLE: Record<(typeof AGENT_RULE_STATES)[number], { metric: string; reason: string }> = {
  test_warning: {
    metric: "new_customers",
    reason: "accepted_values_orders_channel warned on 3 rows.",
  },
  failed_test: { metric: "payments_captured", reason: "unique_payments_id failed on 214 rows." },
  old_data: { metric: "gross_sales", reason: "unique_payments_id failed on 214 rows." },
  broken: { metric: "customer_retention", reason: "rpt_cohorts does not compile." },
};

function told(state: (typeof AGENT_RULE_STATES)[number], choice: AgentRuleChoice) {
  const ex = EXAMPLE[state];
  if (choice === "hold") return heldBackGuidance(ex.metric, ex.reason);
  return agentGuidance({
    state,
    reason: ex.reason,
    trueUpTo:
      state === "old_data" ? { id: "run_4808", number: 4808, at: "yesterday, 14:25" } : null,
  });
}

/**
 * Change what agents get for each state. Saved through the admin-only set_agent_rule settings
 * action; the API refuses anyone else.
 */
export function RuleDrawer({
  workspace,
  project,
  rule,
  onDone,
}: {
  workspace: string;
  project: string;
  rule: AgentRule;
  onDone: () => void;
}) {
  const act = useProjectSettingsAction(workspace, project);
  const [draft, setDraft] = useState<AgentRule>(rule);
  const changed = AGENT_RULE_STATES.some((s) => draft[s] !== rule[s]);
  return (
    <DrawerContent
      title="When a metric is not healthy"
      width={540}
      footer={
        <>
          <span className="flex-1 text-xs text-fg-subtle">Saved changes go in the audit log.</span>
          <Button size="md" onClick={onDone}>
            Cancel
          </Button>
          <Button
            size="md"
            variant="primary"
            disabled={!changed}
            loading={act.isPending}
            onClick={() =>
              act.mutate(
                { action: "set_agent_rule", agentRule: draft },
                {
                  onSuccess: () => {
                    toast("Saved: agents get this from their next question");
                    onDone();
                  },
                  onError: (e) => toast.error(e.message),
                },
              )
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="-mt-1 text-fg-muted">
          What an agent gets when it asks about a metric in each state, in any environment. It
          applies to every agent on this project from its next question.
        </p>
        <div className="flex items-center gap-2.5 border-b border-border-subtle pb-3.5">
          <StatusBadge status="ok">Healthy</StatusBadge>
          <span className="text-fg-muted">Always sent as it is.</span>
        </div>
        {AGENT_RULE_STATES.map((s) => (
          <div key={s} className="flex flex-col gap-2.5 border-b border-border-subtle pb-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex min-w-[200px] flex-1 flex-col items-start gap-1">
                <StatusBadge status={metricStatus[s]}>{metricLabel[s]}</StatusBadge>
                <span className="text-xs text-fg-muted">{WHAT[s]}</span>
              </div>
              <SegmentedControl
                size="lg"
                aria-label={`What agents get for ${metricLabel[s]}`}
                value={draft[s]}
                onValueChange={(v) => setDraft({ ...draft, [s]: v })}
                options={[
                  { value: "warn", label: "Send with a warning" },
                  { value: "hold", label: "Hold back" },
                ]}
              />
            </div>
            <div className="flex flex-col gap-1 rounded-md bg-surface-subtle px-3 py-2.5">
              <span className="text-xs font-medium tracking-wide text-fg-subtle uppercase">
                The agent is told, for example
              </span>
              <span>“{told(s, draft[s])}”</span>
              {draft[s] === "hold" ? (
                <span className="text-xs text-fg-subtle">
                  With its name, state and reason only: no formula, models or figure.
                </span>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </DrawerContent>
  );
}
