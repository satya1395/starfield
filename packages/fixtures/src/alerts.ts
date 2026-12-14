import type {
  AlertDelivery,
  AlertRule,
  AlertRuleInput,
  AlertsAction,
  AlertsPage,
} from "@starfield/contracts";
import { channels } from "./jobs";

const rules: AlertRule[] = [
  {
    id: "rule_prod_failed",
    name: "Production run failed",
    event: "run_failed",
    severity: "any",
    jobs: ["daily_build", "weekly_full_refresh"],
    selector: "",
    channelIds: ["ch_slack_data", "ch_pd"],
    throttle: "immediately",
    threshold: "10m",
    enabled: true,
    lastFired: "18 min ago",
  },
  {
    id: "rule_new_error",
    name: "New error issue",
    event: "issue_new",
    severity: "error",
    jobs: [],
    selector: "",
    channelIds: ["ch_slack_data"],
    throttle: "once per issue",
    threshold: "10m",
    enabled: true,
    lastFired: "18 min ago",
  },
  {
    id: "rule_stripe",
    name: "Stripe source stale",
    event: "source_stale",
    severity: "any",
    jobs: ["hourly_freshness"],
    selector: "source:stripe.*",
    channelIds: ["ch_email"],
    throttle: "once per 6h",
    threshold: "10m",
    enabled: true,
    lastFired: "38 min ago",
  },
  {
    id: "rule_regressed",
    name: "Regressions to on-call",
    event: "issue_regressed",
    severity: "any",
    jobs: [],
    selector: "",
    channelIds: ["ch_pd"],
    throttle: "once per issue",
    threshold: "10m",
    enabled: true,
    lastFired: "Yesterday 11:06",
  },
  {
    id: "rule_slow",
    name: "Slow builds",
    event: "run_duration",
    severity: "any",
    jobs: ["daily_build"],
    selector: "",
    channelIds: ["ch_slack_data"],
    throttle: "once per day",
    threshold: "10m",
    enabled: false,
    lastFired: "never",
  },
];

/** Real `alert_deliveries` rows in the API; here, the last five the demo workspace recorded. */
const deliveries: AlertDelivery[] = [
  {
    id: "del_1",
    severity: "error",
    ok: true,
    text: "daily_build #4812 failed · 2 tests failed",
    rule: "Production run failed",
    channel: "#data-alerts",
    when: "18 min ago",
    runId: "run_4812",
  },
  {
    id: "del_2",
    severity: "error",
    ok: true,
    text: "New issue: unique_stg_payments_payment_id failing",
    rule: "New error issue",
    channel: "#data-alerts",
    when: "18 min ago",
    runId: "run_4812",
  },
  {
    id: "del_3",
    severity: "warning",
    ok: false,
    text: "stripe.payments stale for 7h (warn 2h) — delivery failed: no Slack webhook URL configured for this channel",
    rule: "Stripe source stale",
    channel: "data-eng@acme.com",
    when: "38 min ago",
    runId: "run_4811",
  },
  {
    id: "del_4",
    severity: "error",
    ok: true,
    text: "Regressed: stripe.payments stale beyond 2h",
    rule: "Regressions to on-call",
    channel: "Data platform on-call",
    when: "Yesterday 11:06",
    runId: "run_4805",
  },
  {
    id: "del_5",
    severity: "info",
    ok: true,
    text: "Test alert from acme-analytics",
    rule: "Channel test",
    channel: "Data platform on-call",
    when: "2 days ago",
    runId: null,
  },
];

/** Used by the database seed. */
export const seededDeliveries = deliveries;

let seq = 1;

export function alertsPage(): AlertsPage {
  const used = new Map<string, number>();
  for (const r of rules) for (const c of r.channelIds) used.set(c, (used.get(c) ?? 0) + 1);
  const recent = deliveries;
  const lastByChannel = new Map(recent.map((d) => [d.channel, d] as const));
  return {
    rules,
    channels: channels
      .filter((c) => used.has(c.id))
      .map((c) => {
        const last = lastByChannel.get(c.name);
        return {
          id: c.id,
          name: c.name,
          kind: c.kind,
          rules: used.get(c.id) ?? 0,
          lastDelivery: last ? { ok: last.ok, when: last.when } : null,
        };
      }),
    deliveries7d: {
      sent: recent.filter((d) => d.ok).length,
      failed: recent.filter((d) => !d.ok).length,
    },
    recent,
    jobs: ["daily_build", "hourly_freshness", "weekly_full_refresh", "ci"],
  };
}

export function saveRule(id: string | null, input: AlertRuleInput): AlertRule {
  if (id) {
    const r = rules.find((x) => x.id === id);
    if (r) Object.assign(r, input);
    return r ?? { ...input, id, lastFired: "never" };
  }
  const r: AlertRule = { ...input, id: `rule_${seq++}`, lastFired: "never" };
  rules.unshift(r);
  return r;
}

export function alertsAction(body: AlertsAction) {
  const r = rules.find((x) => x.id === body.id);
  if (!r) return { ok: false };
  if (body.action === "enable") r.enabled = true;
  if (body.action === "disable") r.enabled = false;
  if (body.action === "delete") rules.splice(rules.indexOf(r), 1);
  return { ok: true };
}
