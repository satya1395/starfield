import type { IssueDetail, IssueSummary, IssuesAction, IssuesPage } from "@starfield/contracts";

const occ = (rows: [number, string, string][]) =>
  rows.map(([n, job, when]) => ({ runId: `run_${n}`, run: `#${n}`, job, when }));

/**
 * Seeded demo history. Keys follow the `test:`/`source:`/`run:` signatures `collectEvents()`
 * writes, so a real failure updates the seeded row instead of creating a second one beside it.
 * The `full`/`hint`/`occurrences` half is served by `GET /issues/:id`, never in the list.
 */
type SeededIssue = IssueSummary & IssueDetail & { trend: string; firstSeen: string };

const issues: Omit<SeededIssue, "lastSeenAt" | "mutedUntil" | "latestRunId">[] = [
  {
    id: "test:not_null_orders_customer_id",
    title: "Test not_null_orders_customer_id failing",
    kind: "Test failure",
    severity: "error",
    status: "open",
    count: 2,
    trend: "00000000000011",
    firstSeen: "Yesterday 06:00",
    lastSeen: "18 min ago",
    jobs: ["daily_build"],
    models: ["orders"],
    isNew: true,
    regressed: false,
    example: "Got 214 results, configured to fail if != 0",
    full: "Failure in test not_null_orders_customer_id (models/marts/orders.yml)\n  Got 214 results, configured to fail if != 0\n  compiled code at target/compiled/acme_analytics/models/marts/orders.yml/not_null_orders_customer_id.sql",
    hint: "Preview the 214 failing rows: guest checkouts arriving before the customer record syncs. Relax the test with a where on order_date, or fix the join in stg_orders.",
    occurrences: occ([
      [4812, "daily_build", "18 min ago"],
      [4807, "daily_build", "Yesterday 06:00"],
    ]),
    more: 0,
  },
  {
    id: "test:unique_stg_payments_payment_id",
    title: "Test unique_stg_payments_payment_id failing",
    kind: "Test failure",
    severity: "error",
    status: "open",
    count: 1,
    trend: "00000000000001",
    firstSeen: "18 min ago",
    lastSeen: "18 min ago",
    jobs: ["daily_build"],
    models: ["stg_payments"],
    isNew: true,
    regressed: false,
    example: "Got 3 results, configured to fail if != 0",
    full: "Failure in test unique_stg_payments_payment_id (models/staging/stripe/stg_stripe.yml)\n  Got 3 results, configured to fail if != 0",
    hint: "Three payment ids repeat after Stripe webhook retries. De-duplicate on (payment_id, updated_at desc) in stg_payments.",
    occurrences: occ([[4812, "daily_build", "18 min ago"]]),
    more: 0,
  },
  {
    id: "source:stripe.payments",
    title: "Source stripe.payments stale beyond 2h",
    kind: "Freshness",
    severity: "warning",
    status: "open",
    count: 7,
    trend: "00000200000117",
    firstSeen: "3 days ago",
    lastSeen: "38 min ago",
    jobs: ["hourly_freshness"],
    models: ["stg_payments", "orders", "fct_payments"],
    isNew: false,
    regressed: true,
    example: "WARN freshness of stripe.payments · 7h 7m behind",
    full: "1 of 12 WARN freshness of stripe.payments ............................ [WARN in 1.02s]\n  loaded_at_field _fivetran_synced · max loaded 07:31 · warn_after 2h",
    hint: "The Fivetran connector paused on an API rate limit. Re-check after it resumes, or raise warn_after if 2h is tighter than the loader can deliver.",
    occurrences: occ([
      [4811, "hourly_freshness", "38 min ago"],
      [4809, "hourly_freshness", "1h ago"],
      [4805, "hourly_freshness", "Yesterday 05:00"],
    ]),
    more: 4,
  },
  {
    id: "run:ci · pull requests",
    title: "Compilation error in fct_revenue",
    kind: "Compilation",
    severity: "error",
    status: "open",
    count: 1,
    trend: "00000000000100",
    firstSeen: "Yesterday 11:05",
    lastSeen: "Yesterday 11:05",
    jobs: ["ci · pull requests"],
    models: ["fct_revenue"],
    isNew: false,
    regressed: false,
    example: "depends on 'int_fx_rates' which was not found",
    full: "Compilation Error in model fct_revenue (models/marts/finance/fct_revenue.sql)\n  Model 'model.acme_analytics.fct_revenue' depends on 'int_fx_rates' which was not found",
    hint: "PR #311 renamed int_fx_rates to int_fx_rates_daily. Update the ref() in fct_revenue.",
    occurrences: occ([[4806, "ci · PR #311", "Yesterday 11:05"]]),
    more: 0,
  },
  {
    id: "timeout:fct_orders",
    title: "fct_orders exceeds 90s",
    kind: "Timeout",
    severity: "warning",
    status: "open",
    count: 5,
    trend: "00001010101011",
    firstSeen: "9 days ago",
    lastSeen: "18 min ago",
    jobs: ["daily_build"],
    models: ["fct_orders"],
    isNew: false,
    regressed: false,
    example: "fct_orders [INSERT 0 1 48,211 in 108.2s]",
    full: "138 of 142 OK created sql incremental model marts.fct_orders  [INSERT 0 1 48,211 in 108.2s]\nQuery tagged as slow: fct_orders exceeded the 90s job threshold (warehouse XS)",
    hint: "Duration is up 8% over two weeks. The merge scans the full table because is_incremental() filters a non-clustered column.",
    occurrences: occ([
      [4812, "daily_build", "18 min ago"],
      [4808, "daily_build", "Yesterday 14:22"],
      [4802, "daily_build", "Sat 06:00"],
    ]),
    more: 2,
  },
  {
    id: "run:weekly_full_refresh",
    title: "Warehouse queue time over 30s",
    kind: "Warehouse",
    severity: "warning",
    status: "open",
    count: 3,
    trend: "10000010000010",
    firstSeen: "3 weeks ago",
    lastSeen: "Sun 02:00",
    jobs: ["weekly_full_refresh"],
    models: [],
    isNew: false,
    regressed: false,
    example: "Warehouse queue time exceeded 30s for 3 queries (concurrency 8 on XS)",
    full: "Warehouse queue time exceeded 30s for 3 queries (concurrency 8 on XS)\nPeak queued: 41s at 02:19 UTC during weekly_full_refresh",
    hint: "Only the Sunday full refresh queues. Give it a dedicated S warehouse, or drop threads to 4.",
    occurrences: occ([
      [4804, "weekly_full_refresh", "Sun 02:00"],
      [4771, "weekly_full_refresh", "Aug 24"],
      [4740, "weekly_full_refresh", "Aug 17"],
    ]),
    more: 0,
  },
  {
    id: "test:relationships_orders_customer_id__customers",
    title: "Test relationships_orders_customer_id__customers warning",
    kind: "Test failure",
    severity: "warning",
    status: "open",
    count: 6,
    trend: "00011101010101",
    firstSeen: "2 weeks ago",
    lastSeen: "18 min ago",
    jobs: ["daily_build"],
    models: ["orders", "dim_customers"],
    isNew: false,
    regressed: false,
    example: "WARN 9 relationships_orders_customer_id__customers",
    full: "120 of 322 WARN 9 relationships_orders_customer_id__customers .... [WARN 9 in 1.40s]",
    hint: "Orphaned customer references while the CRM backfill runs. Expected until Sep 12; mute until then.",
    occurrences: occ([
      [4812, "daily_build", "18 min ago"],
      [4808, "daily_build", "Yesterday 14:22"],
      [4807, "daily_build", "Yesterday 06:00"],
    ]),
    more: 3,
  },
  {
    id: "test:accepted_values_payments_status",
    title: "Test accepted_values_payments_status warning",
    kind: "Test failure",
    severity: "warning",
    status: "open",
    count: 2,
    trend: "00000000000011",
    firstSeen: "Yesterday 06:00",
    lastSeen: "18 min ago",
    jobs: ["daily_build"],
    models: ["stg_payments"],
    isNew: true,
    regressed: false,
    example: "WARN 2 accepted_values_payments_status",
    full: "121 of 322 WARN 2 accepted_values_payments_status ................ [WARN 2 in 0.66s]\n  unexpected values: partially_refunded",
    hint: "Stripe introduced the status partially_refunded. Add it to the accepted values list.",
    occurrences: occ([
      [4812, "daily_build", "18 min ago"],
      [4807, "daily_build", "Yesterday 06:00"],
    ]),
    more: 0,
  },
  {
    id: "credentials:transformer_key",
    title: "Warehouse key expires in 3 days",
    kind: "Credentials",
    severity: "error",
    status: "open",
    count: 1,
    trend: "00000000000001",
    firstSeen: "2 days ago",
    lastSeen: "2 days ago",
    jobs: ["daily_build", "hourly_freshness", "weekly_full_refresh"],
    models: [],
    isNew: false,
    regressed: false,
    example: "Key-pair credential for role TRANSFORMER expires Sep 7",
    full: "Key-pair credential for role TRANSFORMER on ACME_PROD expires 2026-09-07 00:00 UTC\nAll scheduled jobs will fail to authenticate after that time.",
    hint: "Rotate the key under Environments → Rotate key. The swap happens without a run interruption.",
    occurrences: [],
    more: 0,
  },
];

/** The full seeded rows, used by the database seed (the API serves the two halves separately). */
export const seededIssues = issues;

/**
 * The mock has no clock of its own: the list is written newest-first, so the sort key follows that
 * order. The API sends the real `issues.last_seen_at`.
 */
const rank = new Map(issues.map((i, n) => [i.id, n] as const));
const lastSeenAt = (id: string) =>
  new Date(Date.now() - (rank.get(id) ?? 0) * 3_600_000).toISOString();

const muted = new Map<string, string | null>();

const summaryOf = (i: (typeof issues)[number]): IssueSummary => ({
  id: i.id,
  title: i.title,
  kind: i.kind,
  severity: i.severity,
  status: i.status,
  count: i.count,
  lastSeen: i.lastSeen,
  lastSeenAt: lastSeenAt(i.id),
  jobs: i.jobs,
  models: i.models,
  isNew: i.isNew,
  regressed: i.regressed,
  example: i.example,
  mutedUntil: i.status === "muted" ? (muted.get(i.id) ?? null) : null,
  latestRunId: i.occurrences[0]?.runId ?? null,
  firstSeen: i.firstSeen,
  trend: i.trend,
});

export function issuesPage(env: string): IssuesPage {
  // Issues are project-level state; a non-production environment has none of its own.
  if (env !== "prod") return { issues: [], scoped: false };
  return { issues: issues.map(summaryOf), scoped: true };
}

export function issueDetail(id: string): IssueDetail | null {
  const i = issues.find((x) => x.id === id);
  return i
    ? { full: i.full, hint: i.hint, occurrences: i.occurrences, more: i.more, models: i.models }
    : null;
}

export function issuesAction(body: IssuesAction) {
  const i = issues.find((x) => x.id === body.id);
  if (!i) return { ok: false };
  if (body.action === "mute") {
    i.status = "muted";
    muted.set(i.id, new Date(Date.now() + 7 * 86_400_000).toISOString());
  }
  if (body.action === "resolve") i.status = "resolved";
  if (body.action === "reopen") {
    i.status = "open";
    muted.delete(i.id);
  }
  return { ok: true };
}
