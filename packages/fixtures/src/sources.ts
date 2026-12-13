import type { SourceChecks, SourceSummary, SourcesAction, SourcesPage } from "@starfield/contracts";

type Seed = [
  string,
  string,
  string,
  number,
  string,
  string,
  string,
  string,
  number,
  string,
  string,
  number,
  string[],
  string,
  string,
];
const seeds: Seed[] = [
  [
    "stripe.payments",
    "Fivetran",
    "every 1h",
    427,
    "2h",
    "12h",
    "Today 07:31",
    "71,930",
    6,
    "models/sources/stripe.yml",
    "_fivetran_synced",
    28,
    ["stg_payments", "orders", "fct_payments", "rpt_revenue"],
    "Connector paused since 07:30 after an API rate-limit; Fivetran retries every 15 min.",
    "gggggggggggggggggwwwwwww",
  ],
  [
    "stripe.customers",
    "Fivetran",
    "every 6h",
    64,
    "6h",
    "24h",
    "Today 13:34",
    "48,211",
    3,
    "models/sources/stripe.yml",
    "_fivetran_synced",
    19,
    ["stg_customers", "dim_customers"],
    "Healthy. Last sync completed in 41s.",
    "gggggggggggggggggggggggg",
  ],
  [
    "stripe.refunds",
    "Fivetran",
    "every 6h",
    64,
    "6h",
    "24h",
    "Today 13:34",
    "2,118",
    2,
    "models/sources/stripe.yml",
    "_fivetran_synced",
    12,
    ["stg_refunds", "fct_payments"],
    "Healthy.",
    "gggggggggggggggggggggggg",
  ],
  [
    "shopify.orders",
    "Fivetran",
    "every 15m",
    12,
    "1h",
    "6h",
    "12 min ago",
    "812,406",
    9,
    "models/sources/shopify.yml",
    "updated_at",
    41,
    ["stg_orders", "orders", "fct_orders", "orders_daily"],
    "Healthy. Incremental sync, ~3k rows per run.",
    "gggggggggggggggggggggggg",
  ],
  [
    "shopify.products",
    "Fivetran",
    "daily",
    12,
    "24h",
    "48h",
    "12 min ago",
    "4,310",
    3,
    "models/sources/shopify.yml",
    "updated_at",
    22,
    ["stg_products", "dim_products"],
    "Healthy.",
    "gggggggggggggggggggggggg",
  ],
  [
    "shopify.customers",
    "Fivetran",
    "every 15m",
    12,
    "24h",
    "48h",
    "12 min ago",
    "48,211",
    2,
    "models/sources/shopify.yml",
    "updated_at",
    17,
    ["stg_customers"],
    "Healthy.",
    "gggggggggggggggggggggggg",
  ],
  [
    "hubspot.contacts",
    "Airbyte",
    "every 30m",
    31,
    "6h",
    "24h",
    "31 min ago",
    "120,447",
    3,
    "models/sources/hubspot.yml",
    "lastmodifieddate",
    64,
    ["stg_hubspot_contacts", "dim_customers"],
    "One failed attempt at 11:10, recovered on the next schedule.",
    "ggggggggggggggggggggggwg",
  ],
  [
    "hubspot.deals",
    "Airbyte",
    "every 30m",
    31,
    "6h",
    "24h",
    "31 min ago",
    "9,802",
    2,
    "models/sources/hubspot.yml",
    "lastmodifieddate",
    33,
    ["stg_hubspot_deals"],
    "Healthy.",
    "gggggggggggggggggggggggg",
  ],
  [
    "ga4.events",
    "BigQuery transfer",
    "daily",
    126,
    "12h",
    "36h",
    "Today 12:32",
    "5.2M",
    4,
    "models/sources/ga4.yml",
    "event_timestamp",
    58,
    ["stg_ga4_events", "sessions", "rpt_traffic"],
    "Daily export lands ~02:00 UTC.",
    "gggggggggggggggggggggggg",
  ],
  [
    "zendesk.tickets",
    "Airbyte",
    "every 1h",
    44,
    "6h",
    "24h",
    "44 min ago",
    "31,590",
    2,
    "models/sources/zendesk.yml",
    "updated_at",
    27,
    ["stg_zendesk_tickets", "rpt_support"],
    "Healthy.",
    "gggggggggggggggggggggggg",
  ],
  [
    "postgres.users",
    "Debezium",
    "streaming",
    3,
    "1h",
    "6h",
    "3 min ago",
    "48,211",
    5,
    "models/sources/app_db.yml",
    "updated_at",
    14,
    ["stg_users", "dim_customers", "fct_signups"],
    "CDC stream, lag under a minute.",
    "gggggggggggggggggggggggg",
  ],
  [
    "postgres.subscriptions",
    "Debezium",
    "streaming",
    3,
    "1h",
    "6h",
    "3 min ago",
    "12,004",
    4,
    "models/sources/app_db.yml",
    "updated_at",
    16,
    ["stg_subscriptions", "fct_mrr", "rpt_revenue"],
    "CDC stream, lag under a minute.",
    "gggggggggggggggggggggggg",
  ],
];

export const minutes = (d: string) => {
  const m = /^(\d+)([mhd])$/.exec(d.trim());
  if (!m) return Number.NaN;
  const n = Number(m[1]);
  return m[2] === "m" ? n : m[2] === "h" ? n * 60 : n * 1440;
};

/** The list half plus the on-expand half; the API serves them from two endpoints. */
type SeededSource = SourceSummary &
  Omit<SourceChecks, "checks"> & {
    state: SourceSummary["state"];
  };

const sources: SeededSource[] = seeds.map(
  ([
    name,
    loader,
    schedule,
    lagMinutes,
    warnAfter,
    errorAfter,
    lastLoaded,
    rows,
    usedBy,
    file,
    loadedAtField,
    columns,
    downstream,
    note,
    history,
  ]) => ({
    name,
    loader,
    schedule,
    lagMinutes,
    warnAfter,
    errorAfter,
    state: "fresh",
    lastLoaded,
    rows,
    usedBy,
    file,
    loadedAtField,
    columns,
    downstream,
    note,
    history,
    snoozedUntil: null,
  }),
);

function refreshState(s: SeededSource) {
  s.state =
    s.lagMinutes >= minutes(s.errorAfter)
      ? "error"
      : s.lagMinutes >= minutes(s.warnAfter)
        ? "stale"
        : "fresh";
}
for (const s of sources) refreshState(s);

/** The full seeded rows, used by the database seed (the API serves the two halves separately). */
export const seededSources = sources;

const summaryOf = (s: SeededSource): SourceSummary => ({
  name: s.name,
  loader: s.loader,
  lagMinutes: s.lagMinutes,
  warnAfter: s.warnAfter,
  state: s.state,
  usedBy: s.usedBy,
  history: s.history,
  snoozedUntil: s.snoozedUntil,
});

export function sourcesPage(env: string): SourcesPage {
  // Freshness is project-level state; a non-production environment has no checks of its own.
  if (env !== "prod") return { sources: [], loaders: [], lastCheck: null, scoped: false };
  return {
    sources: sources.map(summaryOf),
    loaders: Array.from(new Set(sources.map((s) => s.loader))),
    lastCheck: { id: "run_4811", number: 4811, when: "38 min ago" },
    scoped: true,
  };
}

export function sourceChecks(name: string): SourceChecks | null {
  const s = sources.find((x) => x.name === name);
  if (!s) return null;
  return {
    note: s.note,
    schedule: s.schedule,
    rows: s.rows,
    warnAfter: s.warnAfter,
    errorAfter: s.errorAfter,
    file: s.file,
    loadedAtField: s.loadedAtField,
    columns: s.columns,
    downstream: s.downstream,
    lastLoaded: s.lastLoaded,
    checks: [4811, 4809, 4805].map((n, i) => ({
      runId: `run_${n}`,
      run: `#${n}`,
      status: i === 0 ? s.state : ("fresh" as const),
      minutes: s.lagMinutes,
      when: ["38 min ago", "1h ago", "Yesterday 05:00"][i] ?? "",
    })),
  };
}

export function sourcesAction(body: SourcesAction) {
  const s = sources.find((x) => x.name === body.source);
  switch (body.action) {
    // `check` and `check_all` queue a real dbt source freshness run against the API.
    case "check":
    case "check_all":
      return { ok: true, run: null };
    case "snooze":
    case "unsnooze":
      if (s)
        s.snoozedUntil =
          body.action === "snooze" ? new Date(Date.now() + 86_400_000).toISOString() : null;
      break;
    case "thresholds":
      if (s) {
        s.warnAfter = body.warnAfter || "2h";
        s.errorAfter = body.errorAfter || "12h";
        refreshState(s);
      }
      break;
  }
  return { ok: true, run: null };
}
