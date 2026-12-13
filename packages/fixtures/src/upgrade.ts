import {
  dbtVersionOf,
  type UpgradeNight,
  type UpgradeReport,
  type UpgradeRunRef,
} from "@starfield/contracts";

/**
 * Fixture for the upgrade report: one probe job pinned to the next dbt line,
 * building nightly against an environment that does not feed lineage, compared night by
 * night with the nearest production run on the project's current line.
 */

const iso = (daysAgo: number, hour: number): string => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
};

function probeRef(
  daysAgo: number,
  number: number,
  durationMs: number,
  failed = false,
): UpgradeRunRef {
  return {
    id: `run_up${number}`,
    number,
    version: dbtVersionOf("1.12"),
    status: failed ? "failed" : "succeeded",
    durationMs,
    startedAt: iso(daysAgo, 2),
  };
}

function baselineRef(daysAgo: number, number: number, durationMs: number): UpgradeRunRef {
  return {
    id: `run_${number}`,
    number,
    version: dbtVersionOf("1.11"),
    status: "succeeded",
    durationMs,
    startedAt: iso(daysAgo, 1),
  };
}

export function upgradeReport(days = 30): UpgradeReport {
  const nights: UpgradeNight[] = [
    {
      probe: probeRef(0, 4918, 36_000),
      baseline: baselineRef(0, 4917, 40_000),
      modelsFailedOnlyOnProbe: [],
      modelsFailedOnlyOnBaseline: [],
      testsChanged: [],
      deprecations: [],
      verdict: "clean",
      summary: "No changes: same models built, same tests passed.",
    },
    {
      probe: probeRef(1, 4909, 39_000),
      baseline: baselineRef(1, 4907, 41_000),
      modelsFailedOnlyOnProbe: ["fct_orders"],
      modelsFailedOnlyOnBaseline: [],
      testsChanged: [
        { name: "unique_dim_customers_customer_id", baseline: "pass", probe: "fail" },
        { name: "not_null_fct_orders_order_id", baseline: "fail", probe: "pass" },
      ],
      deprecations: [
        { message: "The `materialized='ephemeral'` default for seeds is deprecated", count: 4 },
        {
          message: "`dbt.utils.surrogate_key` argument order changes in a future release",
          count: 2,
        },
      ],
      verdict: "differs",
      summary:
        "fct_orders failed only on 1.12; unique_dim_customers_customer_id started failing, not_null_fct_orders_order_id started passing.",
    },
    {
      probe: probeRef(2, 4896, 37_000),
      baseline: baselineRef(2, 4895, 42_000),
      modelsFailedOnlyOnProbe: [],
      modelsFailedOnlyOnBaseline: [],
      testsChanged: [],
      deprecations: [],
      verdict: "clean",
      summary: "No changes: same models built, same tests passed.",
    },
    {
      probe: probeRef(3, 4883, 11_000, true),
      baseline: baselineRef(3, 4881, 40_000),
      modelsFailedOnlyOnProbe: [],
      modelsFailedOnlyOnBaseline: [],
      testsChanged: [],
      deprecations: [],
      verdict: "probe_failed",
      summary: "The probe run itself failed before results could be compared.",
    },
    {
      probe: probeRef(4, 4870, 38_000),
      baseline: baselineRef(4, 4869, 40_000),
      modelsFailedOnlyOnProbe: [],
      modelsFailedOnlyOnBaseline: [],
      testsChanged: [],
      deprecations: [],
      verdict: "clean",
      summary: "No changes: same models built, same tests passed.",
    },
    {
      probe: probeRef(5, 4857, 37_000),
      baseline: baselineRef(5, 4855, 41_000),
      modelsFailedOnlyOnProbe: [],
      modelsFailedOnlyOnBaseline: [],
      testsChanged: [],
      deprecations: [],
      verdict: "clean",
      summary: "No changes: same models built, same tests passed.",
    },
  ];

  const totals = {
    nights: nights.length,
    clean: nights.filter((n) => n.verdict === "clean").length,
    differing: nights.filter((n) => n.verdict === "differs").length,
    failed: nights.filter((n) => n.verdict === "probe_failed").length,
    noBaseline: nights.filter((n) => n.verdict === "no_baseline").length,
  };

  return {
    project: {
      slug: "acme-analytics",
      name: "Acme Analytics",
      line: "1.11",
      version: dbtVersionOf("1.11"),
    },
    days,
    probes: [
      {
        jobId: "job_upgrade_probe",
        jobSlug: "upgrade_probe",
        jobName: "upgrade_probe",
        line: "1.12",
        version: dbtVersionOf("1.12"),
        environmentSlug: "upgrade",
        environmentName: "Upgrade",
        nights,
        totals,
        rollup: `${totals.clean} of ${totals.nights} nights clean · ${totals.differing} night${totals.differing === 1 ? "" : "s"} differs · ${totals.failed} probe failed`,
      },
    ],
  };
}

export function emptyUpgradeReport(days = 30): UpgradeReport {
  return {
    project: {
      slug: "acme-analytics",
      name: "Acme Analytics",
      line: "1.11",
      version: dbtVersionOf("1.11"),
    },
    days,
    probes: [],
  };
}
