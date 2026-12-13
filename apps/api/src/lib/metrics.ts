import { DBT_LINES } from "@starfield/contracts";
import { env } from "../env";

/** CloudWatch namespace of the API's own metrics; the stage alarms in infra/cdk read it. */
export const METRICS_NAMESPACE = "starfield";

/**
 * Metrics the deploy alarms watch (docs/RELEASES.md, "Deploy alarms and rollback"). Renaming one
 * silently disarms its alarm: change `infra/cdk/lib/api-stack.ts` in the same commit.
 */
export type DeployMetricName = "RunnerClaimFailed" | "RunCouldNotStart" | "RunnerAuthRejected";

/**
 * Everything else the API counts. Renaming one disarms whatever reads it: the stage
 * alarms in `infra/cdk/lib/observability-stack.ts` and docs/OPERATIONS.md "Observability".
 */
export type AppMetricName =
  | "QueuedRuns"
  | "OldestQueuedRunAgeSeconds"
  | "RunnerTasksLaunched"
  | "RunDurationSeconds"
  | "ScheduledRunSucceeded"
  | "WebhookDelivery"
  | "ConnectionTest"
  | "GithubRateLimitRemaining"
  | "RunsCreated";

export type MetricName = DeployMetricName | AppMetricName;

/**
 * The only dimensions a metric may carry besides `Stage`. A workspace or project slug is never
 * one of them: it is high cardinality (a custom metric per tenant) and it puts workspace names
 * into a metric store that is not tenant-scoped (docs/SECURITY.md).
 */
export interface MetricDimensions {
  /** dbt minor line, e.g. `1.12`. */
  DbtLine?: string;
  /** How the thing ended: `ok`, `fail`, `error`, `skipped`… */
  Outcome?: string;
  /** What kind of thing it was: run kind, webhook event. */
  Kind?: string;
}

type MetricUnit = "Count" | "Seconds";

/** The lines the runner image ships; anything else is bucketed so the dimension stays bounded. */
const KNOWN_LINES = new Set(Object.keys(DBT_LINES));

/**
 * `runs.dbt_version` is an exact version recorded at claim ("1.12.3") and is null before a run is
 * claimed. The metric dimension is the line, so old rows and unknown versions cannot invent a new
 * dimension value each release.
 */
export function dbtLineOf(version: string | null | undefined): string {
  if (!version) return "unknown";
  const line = version.split(".").slice(0, 2).join(".");
  return KNOWN_LINES.has(line) ? line : "unknown";
}

/**
 * Counts one occurrence as a CloudWatch Embedded Metric Format line. The container's stdout goes
 * to CloudWatch Logs, which extracts the metric (dimension `Stage`) from the line itself: no SDK
 * call, nothing to fail. Locally it is just a JSON line in the console.
 *
 * Extra dimensions are emitted as their own dimension sets *alongside* `[Stage]`, never combined
 * with each other: `RunDurationSeconds` with a line and an outcome gives `Stage`, `Stage+DbtLine`
 * and `Stage+Outcome`, so an alarm can still read the stage-wide number.
 */
export function metric(
  name: MetricName,
  value = 1,
  opts: { unit?: MetricUnit; dimensions?: MetricDimensions } = {},
) {
  const extra = Object.entries(opts.dimensions ?? {}).filter(
    ([, v]) => typeof v === "string" && v !== "",
  ) as [string, string][];
  console.log(
    JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [
          {
            Namespace: METRICS_NAMESPACE,
            Dimensions: [["Stage"], ...extra.map(([k]) => ["Stage", k])],
            Metrics: [{ Name: name, Unit: opts.unit ?? "Count" }],
          },
        ],
      },
      Stage: env.STAGE,
      ...Object.fromEntries(extra),
      [name]: value,
    }),
  );
}
