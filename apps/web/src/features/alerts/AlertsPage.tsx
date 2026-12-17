import type { AlertEvent, AlertRule, AlertRuleInput } from "@starfield/contracts";
import {
  Badge,
  Button,
  Card,
  Chip,
  cn,
  Drawer,
  DrawerContent,
  EmptyState,
  Field,
  Input,
  PageHeader,
  StatTile,
  StatusDot,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { ChannelPicker } from "@/features/jobs/ChannelPicker";
import { useProjectNav } from "@/features/shell/useProjectNav";
import {
  alertsQuery,
  channelsQuery,
  useAlertsAction,
  useSaveRule,
  useTestChannel,
} from "@/lib/api/queries";
import { useCanEdit } from "@/lib/role";

export interface RulePrefill {
  name?: string;
  event?: AlertEvent;
  severity?: "any" | "error" | "warning";
  jobs?: string;
  selector?: string;
}

const events: { id: AlertEvent; label: string; hint: string }[] = [
  {
    id: "run_failed",
    label: "Run failed",
    hint: "Any step exits non-zero. Cancelled runs are ignored.",
  },
  {
    id: "test_failed",
    label: "Test failed",
    hint: "A test with severity error fails; warnings never page.",
  },
  {
    id: "source_stale",
    label: "Source stale",
    hint: "A source crosses its warn or error freshness threshold.",
  },
  { id: "issue_new", label: "New issue", hint: "A signature seen for the first time in 30 days." },
  { id: "issue_regressed", label: "Issue regressed", hint: "A resolved issue recurs." },
  { id: "run_duration", label: "Run slower than", hint: "A run exceeds the duration below." },
  {
    id: "metric_health",
    label: "Metric unhealthy",
    hint: "A run leaves a metric Failed test, Old data or Broken (errors) or Test warning (a warning).",
  },
  {
    id: "credential_expiry",
    label: "Credential expiring",
    hint: "A warehouse key or token is within 7 days of expiry.",
  },
];
const eventLabel = (e: AlertEvent) => events.find((x) => x.id === e)?.label ?? e;
const brand: Record<string, string> = {
  slack: "#4a154b",
  pagerduty: "#06ac38",
  email: "#5b6472",
  github: "#0e1116",
  webhook: "#5b6472",
  teams: "#5059c9",
};

const preview = (
  event: AlertEvent,
  threshold: string,
): { title: string; body: string; tone: "err" | "warn" } =>
  ({
    run_failed: {
      title: "daily_build #4812 failed",
      body: "2 tests failed in step 5 of 6 (dbt test). 142 models built; orders and 6 downstream models are stale.",
      tone: "err" as const,
    },
    test_failed: {
      title: "not_null_orders_customer_id failed",
      body: "214 failing rows on orders. First seen yesterday 06:00.",
      tone: "err" as const,
    },
    source_stale: {
      title: "stripe.payments is stale",
      body: "7h 7m behind, warn threshold 2h. Fivetran connector paused on a rate limit.",
      tone: "warn" as const,
    },
    issue_new: {
      title: "New issue: unique_stg_payments_payment_id failing",
      body: "Got 3 results, configured to fail if != 0. First seen 18 min ago in daily_build #4812.",
      tone: "err" as const,
    },
    issue_regressed: {
      title: "Regressed: stripe.payments stale beyond 2h",
      body: "Resolved 3 days ago, recurred in hourly_freshness #4811.",
      tone: "warn" as const,
    },
    run_duration: {
      title: `daily_build ran ${threshold}+`,
      body: `daily_build #4812 took 6m 41s, above the ${threshold} threshold. Slowest model fct_orders 1m 48s.`,
      tone: "warn" as const,
    },
    metric_health: {
      title: "gross_sales went from Healthy to Old data",
      body: "unique_stg_payments_payment_id failed on 214 rows. True up to run #4808. daily_build #4812 · Production",
      tone: "err" as const,
    },
    credential_expiry: {
      title: "Warehouse key expires in 3 days",
      body: "Key-pair for role TRANSFORMER on ACME_PROD expires Sep 7. Scheduled runs fail after that.",
      tone: "warn" as const,
    },
  })[event];

export function AlertsPage({
  workspace,
  project,
  ruleId,
  prefill,
  onRule,
}: {
  workspace: string;
  project: string;
  ruleId: string | "new" | null;
  prefill: RulePrefill;
  onRule: (id: string | "new" | null) => void;
}) {
  const { data } = useSuspenseQuery(alertsQuery(workspace, project));
  const { data: channels = [] } = useQuery(channelsQuery(workspace));
  const act = useAlertsAction(workspace, project);
  const test = useTestChannel(workspace, project);
  const navigate = useNavigate();
  const go = useProjectNav(workspace, project);
  // Creating, editing, enabling, deleting a rule and testing a channel all need
  // requireProjectRole "developer" on the API (quality.ts alerts/channels routes); a viewer only
  // reads, and a hand-typed ?rule=new or ?rule=<id> falls back to no drawer.
  const canEdit = useCanEdit(workspace, project);
  const effectiveRuleId = canEdit ? ruleId : null;
  const active = data.rules.filter((r) => r.enabled).length;
  const editing =
    effectiveRuleId && effectiveRuleId !== "new"
      ? (data.rules.find((r) => r.id === effectiveRuleId) ?? null)
      : null;
  const chName = (id: string) =>
    channels.find((c) => c.id === id)?.name ?? data.channels.find((c) => c.id === id)?.name ?? id;
  const chKind = (id: string) => channels.find((c) => c.id === id)?.kind ?? "slack";

  return (
    <>
      <PageHeader
        title="Alert rules"
        meta={
          <span className="text-fg-subtle">
            Route specific failures to the right channel, with throttling
          </span>
        }
        actions={
          canEdit ? (
            <Button variant="primary" onClick={() => onRule("new")}>
              <Plus className="size-3.5" aria-hidden /> New rule
            </Button>
          ) : undefined
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Rules"
          value={data.rules.length}
          sub={`${data.rules.filter((r) => r.enabled).length} enabled`}
        />
        <StatTile
          label="Channels"
          value={data.channels.length}
          sub={`${data.channels.filter((c) => c.lastDelivery && !c.lastDelivery.ok).length} with a failed delivery`}
          tone={
            data.channels.some((c) => c.lastDelivery && !c.lastDelivery.ok) ? "warn" : "default"
          }
        />
        <StatTile
          label="Alerts sent · 7d"
          value={data.deliveries7d.sent}
          sub={
            data.deliveries7d.failed
              ? `${data.deliveries7d.failed} failed to deliver`
              : "all delivered"
          }
          tone={data.deliveries7d.failed ? "warn" : "default"}
        />
        <StatTile
          label="Failed deliveries"
          value={data.recent.filter((d) => !d.ok).length}
          sub="in the recent list"
          tone={data.recent.some((d) => !d.ok) ? "warn" : "default"}
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-[2.2fr_1fr]">
        <Card
          title="Rules"
          meta={
            <span className="text-xs">
              {data.rules.length} rules · {active} active
            </span>
          }
          actions={
            <span className="text-xs text-fg-subtle">
              Evaluated after every run and freshness check
            </span>
          }
        >
          {data.rules.length === 0 ? (
            <EmptyState
              title="No rules yet."
              description="Failures are only visible on the Issues screen until you add one."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  {canEdit ? <TableHead className="w-[48px]">On</TableHead> : null}
                  <TableHead>Rule</TableHead>
                  <TableHead>When</TableHead>
                  <TableHead>Send to</TableHead>
                  <TableHead className="w-[110px]">Last fired</TableHead>
                  <TableHead className="w-[120px]" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rules.map((r) => (
                  <TableRow
                    key={r.id}
                    clickable={canEdit}
                    selected={editing?.id === r.id}
                    onClick={() => canEdit && onRule(r.id)}
                    className={cn(!r.enabled && "opacity-60")}
                  >
                    {canEdit ? (
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <Switch
                          checked={r.enabled}
                          aria-label={`${r.enabled ? "Disable" : "Enable"} ${r.name}`}
                          onCheckedChange={(on) =>
                            act.mutate(
                              { action: on ? "enable" : "disable", id: r.id },
                              {
                                onSuccess: () => toast(`${on ? "Enabled" : "Disabled"} ${r.name}`),
                              },
                            )
                          }
                        />
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <span className="flex flex-col">
                        <span className="font-medium">{r.name}</span>
                        <span className="text-xs text-fg-subtle">{r.throttle}</span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col">
                        <span>
                          {eventLabel(r.event)}
                          {r.event === "run_duration" ? ` ${r.threshold}` : ""}
                          {r.severity !== "any" ? ` · severity ${r.severity}` : ""}
                        </span>
                        <span className="font-mono text-xs text-fg-subtle">
                          {r.jobs.length ? r.jobs.join(", ") : "any job"}
                          {r.selector ? ` · ${r.selector}` : ""}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {r.channelIds.map((id) => (
                          <span
                            key={id}
                            className="inline-flex items-center gap-1 rounded-pill border border-border px-2 text-xs"
                          >
                            <span
                              className="size-1.5 rounded-full"
                              style={{ background: brand[chKind(id)] }}
                              aria-hidden
                            />
                            {chName(id)}
                          </span>
                        ))}
                      </span>
                    </TableCell>
                    <TableCell muted>{r.lastFired}</TableCell>
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      {canEdit ? (
                        <span className="inline-flex gap-1">
                          {r.channelIds[0] ? (
                            <Button
                              size="sm"
                              onClick={() =>
                                test.mutate(r.channelIds[0] as string, {
                                  onSuccess: () => toast.success(`Test alert sent for ${r.name}`),
                                })
                              }
                            >
                              Test
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            onClick={() =>
                              act.mutate(
                                { action: "delete", id: r.id },
                                { onSuccess: () => toast(`Deleted ${r.name}`) },
                              )
                            }
                          >
                            Delete
                          </Button>
                        </span>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
        <div className="flex flex-col gap-4">
          <Card
            title="Channels"
            meta={<span className="text-xs">workspace-level · shared by all projects</span>}
            actions={
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  navigate({
                    to: "/w/$workspace/$section",
                    params: { workspace, section: "channels" },
                  })
                }
              >
                + Add channel
              </Button>
            }
          >
            <ul className="divide-y divide-border-subtle">
              {data.channels.map((c) => (
                <li key={c.id} className="flex items-center gap-3 px-4 py-2">
                  <span
                    className="flex size-7 items-center justify-center rounded-sm text-2xs font-bold text-white"
                    style={{ background: brand[c.kind] }}
                  >
                    {c.kind === "slack"
                      ? "S"
                      : c.kind === "pagerduty"
                        ? "PD"
                        : c.kind === "email"
                          ? "@"
                          : c.kind === "github"
                            ? "GH"
                            : "{}"}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium">{c.name}</span>
                    <span className="text-xs text-fg-subtle">
                      {c.kind} · {c.rules} rule{c.rules === 1 ? "" : "s"}
                    </span>
                  </span>
                  <span className="flex items-center gap-1 text-xs">
                    {c.lastDelivery ? (
                      <>
                        <StatusDot status={c.lastDelivery.ok ? "ok" : "err"} className="size-1.5" />
                        <span className={c.lastDelivery.ok ? "text-ok-fg" : "text-err-fg"}>
                          {c.lastDelivery.ok ? "Delivered" : "Failed"} {c.lastDelivery.when}
                        </span>
                      </>
                    ) : (
                      <span className="text-fg-subtle">Never used</span>
                    )}
                  </span>
                  {canEdit ? (
                    <Button
                      size="sm"
                      loading={test.isPending && test.variables === c.id}
                      onClick={() =>
                        test.mutate(c.id, {
                          onSuccess: (r) =>
                            r.ok
                              ? toast.success(`Sent to ${c.name} · ${r.detail}`)
                              : toast.error(`Could not send to ${c.name}: ${r.detail}`),
                        })
                      }
                    >
                      Test
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Recently sent" meta={<span className="text-xs">last 7 days</span>}>
            {data.recent.length === 0 ? (
              <EmptyState title="Nothing delivered yet." />
            ) : (
              <ul className="divide-y divide-border-subtle">
                {data.recent.map((r) => (
                  <li key={r.id} className="flex items-start gap-2.5 px-4 py-2">
                    <StatusDot
                      status={
                        !r.ok
                          ? "err"
                          : r.severity === "error"
                            ? "err"
                            : r.severity === "warning"
                              ? "warn"
                              : "neutral"
                      }
                      className="mt-1.5"
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-sm">{r.text}</span>
                      <span className="text-xs text-fg-subtle">
                        {r.rule} → {r.channel} · {r.when}
                        {r.runId ? (
                          <>
                            {" · "}
                            <button
                              type="button"
                              className="text-accent hover:underline"
                              onClick={() => go(`runs/${r.runId}`)}
                            >
                              open run
                            </button>
                          </>
                        ) : null}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      <Drawer open={effectiveRuleId !== null} onOpenChange={(o) => !o && onRule(null)}>
        {effectiveRuleId ? (
          <RuleDrawer
            key={effectiveRuleId}
            workspace={workspace}
            project={project}
            rule={editing}
            prefill={effectiveRuleId === "new" ? prefill : {}}
            jobs={data.jobs}
            onClose={() => onRule(null)}
          />
        ) : null}
      </Drawer>
    </>
  );
}

function RuleDrawer({
  workspace,
  project,
  rule,
  prefill,
  jobs,
  onClose,
}: {
  workspace: string;
  project: string;
  rule: AlertRule | null;
  prefill: RulePrefill;
  jobs: string[];
  onClose: () => void;
}) {
  const save = useSaveRule(workspace, project);
  const test = useTestChannel(workspace, project);
  const [d, setD] = useState<AlertRuleInput>(() =>
    rule
      ? { ...rule }
      : {
          name: prefill.name ?? "",
          event: prefill.event ?? "run_failed",
          severity: prefill.severity ?? "any",
          jobs: prefill.jobs ? prefill.jobs.split(",").filter(Boolean) : [],
          selector: prefill.selector ?? "",
          channelIds: [],
          throttle: "once per issue",
          threshold: "10m",
          enabled: true,
        },
  );
  const [touched, setTouched] = useState(false);
  const patch = (p: Partial<AlertRuleInput>) => setD((x) => ({ ...x, ...p }));
  const ev = events.find((e) => e.id === d.event);
  const pv = preview(d.event, d.threshold || "10m");
  const nameErr = touched && !d.name.trim() ? "Give the rule a name." : undefined;
  const chErr = touched && d.channelIds.length === 0 ? "Pick at least one channel." : undefined;
  const submit = () => {
    setTouched(true);
    if (!d.name.trim() || d.channelIds.length === 0) return;
    save.mutate(
      { id: rule?.id ?? null, input: d },
      {
        onSuccess: (r) => {
          toast.success(`${rule ? "Saved" : "Created"} rule: ${r.name}`);
          onClose();
        },
      },
    );
  };
  return (
    <DrawerContent
      title={rule ? "Edit rule" : "New alert rule"}
      width={560}
      footer={
        <>
          <Button
            disabled={!d.channelIds[0] || test.isPending}
            onClick={() =>
              test.mutate(d.channelIds[0] as string, {
                onSuccess: () => toast.success("Test alert sent"),
              })
            }
          >
            Send test alert
          </Button>
          <span className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {rule ? "Save changes" : "Create rule"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 px-5 py-4">
        <Field label="Name" error={nameErr} required>
          {({ id }) => (
            <Input
              id={id}
              value={d.name}
              placeholder="e.g. Production run failed"
              onChange={(e) => patch({ name: e.target.value })}
              onBlur={() => setTouched(true)}
            />
          )}
        </Field>
        <Field label="When" hint={ev?.hint}>
          {() => (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-1.5">
                {events.map((e) => (
                  <Chip
                    key={e.id}
                    selected={d.event === e.id}
                    onClick={() => patch({ event: e.id })}
                  >
                    {e.label}
                  </Chip>
                ))}
              </div>
              {d.event === "run_duration" ? (
                <label className="flex items-center gap-2 text-sm">
                  longer than
                  <Input
                    mono
                    value={d.threshold}
                    onChange={(e) => patch({ threshold: e.target.value })}
                    className="w-[90px]"
                    aria-label="Duration threshold"
                  />
                  <span className="text-xs text-fg-subtle">e.g. 10m, 1h</span>
                </label>
              ) : null}
            </div>
          )}
        </Field>
        <Field label="Only if">
          {() => (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-xs text-fg-subtle">Severity</span>
                <div className="flex gap-1.5">
                  {(["any", "error", "warning"] as const).map((s) => (
                    <Chip
                      key={s}
                      selected={d.severity === s}
                      onClick={() => patch({ severity: s })}
                    >
                      {s === "any" ? "Any" : s === "error" ? "Error only" : "Warning only"}
                    </Chip>
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-xs text-fg-subtle">Jobs</span>
                <div className="flex flex-wrap gap-1.5">
                  {jobs.map((j) => (
                    <Chip
                      key={j}
                      mono
                      selected={d.jobs.includes(j)}
                      onClick={() =>
                        patch({
                          jobs: d.jobs.includes(j) ? d.jobs.filter((x) => x !== j) : [...d.jobs, j],
                        })
                      }
                    >
                      {j}
                    </Chip>
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-xs text-fg-subtle">Selector</span>
                <Input
                  mono
                  value={d.selector}
                  placeholder={
                    d.event === "metric_health"
                      ? "optional · a metric name, e.g. gross_sales  ·  finance_*"
                      : "optional · e.g. tag:finance  ·  +orders  ·  source:stripe.*"
                  }
                  onChange={(e) => patch({ selector: e.target.value })}
                />
              </div>
              <p className="text-xs text-fg-muted">
                Applies to {d.jobs.length ? d.jobs.join(", ") : "every job"}
                {d.selector
                  ? `, limited to ${d.event === "metric_health" ? "metrics" : "nodes"} matching ${d.selector}`
                  : ""}
                .
              </p>
            </div>
          )}
        </Field>
        <Field label="Send to" error={chErr}>
          {() => (
            <ChannelPicker
              workspace={workspace}
              value={d.channelIds}
              onChange={(ids) => patch({ channelIds: ids })}
            />
          )}
        </Field>
        <Field
          label="Throttle"
          hint={
            d.event === "metric_health"
              ? "Once per issue sends when a run makes a metric worse, not on every run that repeats it."
              : "Repeats of the same issue are grouped; a resolved issue that recurs always alerts."
          }
        >
          {() => (
            <div className="flex flex-wrap gap-1.5">
              {(["immediately", "once per issue", "once per 6h", "once per day"] as const).map(
                (t) => (
                  <Chip key={t} selected={d.throttle === t} onClick={() => patch({ throttle: t })}>
                    {t}
                  </Chip>
                ),
              )}
            </div>
          )}
        </Field>
        <Field label="Preview">
          {() => (
            <div className="flex gap-3 rounded-md border border-border bg-surface-subtle p-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-accent text-sm font-semibold text-fg-on-accent">
                A
              </span>
              <div
                className={cn(
                  "flex min-w-0 flex-1 flex-col gap-1 border-l-[3px] pl-3",
                  pv.tone === "err" ? "border-err" : "border-warn",
                )}
              >
                <span className="text-xs">
                  <strong>acme-analytics</strong> <Badge>APP</Badge>{" "}
                  <span className="text-fg-subtle">now</span>
                </span>
                <span className="text-sm font-semibold">{pv.title}</span>
                <span className="text-sm text-fg-muted">{pv.body}</span>
                <span className="font-mono text-xs text-fg-subtle">
                  acme-analytics · production · rule: {d.name || "untitled"}
                </span>
                <span className="flex gap-1.5 pt-1">
                  {(d.event === "metric_health"
                    ? ["Open metric"]
                    : ["Open run", "Re-run from failure", "Mute 7d"]
                  ).map((b) => (
                    <span
                      key={b}
                      className="rounded-sm border border-border bg-surface px-2 py-0.5 text-xs"
                    >
                      {b}
                    </span>
                  ))}
                </span>
              </div>
            </div>
          )}
        </Field>
      </div>
    </DrawerContent>
  );
}
