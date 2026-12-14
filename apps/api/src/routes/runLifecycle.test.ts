import { createHash, randomBytes } from "node:crypto";
import { RUNNER_PROTOCOL_CURRENT } from "@starfield/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drainAlertEvaluations } from "../alerts/evaluate";
import { createApp } from "../app";
import { getSystemDb, schema, withTenant } from "../db";
import { ingestManifest, parseManifest } from "../lib/manifest";
import { deleteSecret, storeSecret } from "../lib/secrets";
import { bufferUpTo, buildSpec, timeoutSeconds } from "./runner";

/**
 * A run from start to finish, on a project of its own so nothing else in the suite moves its
 * numbers, issues or alert rules: how runs are numbered and cancelled, what the runner is sent,
 * what its results and manifest change, and when an alert is sent.
 *
 * Needs TEST_DATABASE_URL (see apps/api/CLAUDE.md); skips without a reachable database.
 */

const app = createApp();
const cookies: string[] = [];
const user = (path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      cookie: cookies.join("; "),
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
  });
const withToken =
  (token: string) =>
  (path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "x-runner-protocol": String(RUNNER_PROTOCOL_CURRENT),
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });

async function dbReachable() {
  try {
    await getSystemDb().execute("select 1");
    return true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

type Fixture = {
  workspaceId: string;
  project: typeof schema.projects.$inferSelect;
  connectionId: string;
  prod: typeof schema.environments.$inferSelect;
  preview: typeof schema.environments.$inferSelect;
  job: typeof schema.jobs.$inferSelect;
  secretRef: string;
};
let fx: Fixture | null = null;
const tag = randomBytes(3).toString("hex");
const base = () => `/api/workspaces/acme-data/projects/${fx?.project.slug}`;
let nextNumber = 5000;

/** A run a runner holds: running, with a token the test knows. */
async function heldRun(over: Partial<typeof schema.runs.$inferInsert> = {}) {
  if (!fx) throw new Error("fixture missing");
  const token = randomBytes(32).toString("base64url");
  const [run] = await getSystemDb()
    .insert(schema.runs)
    .values({
      workspaceId: fx.workspaceId,
      projectId: fx.project.id,
      number: nextNumber++,
      jobId: fx.job.id,
      jobName: fx.job.name,
      environmentId: fx.prod.id,
      status: "running",
      kind: "manual",
      trigger: "Manual · lifecycle test",
      commands: fx.job.commands,
      result: "",
      claimedAt: new Date(),
      startedAt: new Date(),
      runnerTokenHash: createHash("sha256").update(token).digest("hex"),
      runnerTokenExpiresAt: new Date(Date.now() + 3_600_000),
      ...over,
    })
    .returning();
  if (!run) throw new Error("could not create a run");
  return { run, runner: withToken(token), path: `/api/runner/runs/${run.id}` };
}

const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });

const node = (over: Record<string, unknown>) => ({
  executionMs: 10,
  rows: null,
  failures: null,
  message: "",
  ...over,
});

const testRow = async (name: string) => {
  if (!fx) throw new Error("fixture missing");
  const [row] = await getSystemDb()
    .select()
    .from(schema.tests)
    .where(and(eq(schema.tests.projectId, fx.project.id), eq(schema.tests.name, name)))
    .limit(1);
  return row ?? null;
};

const issueRow = async (key: string) => {
  if (!fx) throw new Error("fixture missing");
  const [row] = await getSystemDb()
    .select()
    .from(schema.issues)
    .where(and(eq(schema.issues.projectId, fx.project.id), eq(schema.issues.key, key)))
    .limit(1);
  return row ?? null;
};

beforeAll(async () => {
  if (!(await dbReachable())) return;
  const db = getSystemDb();
  const [ws] = await db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, "acme-data"))
    .limit(1);
  if (!ws) throw new Error("seed workspace acme-data is missing");
  const [project] = await db
    .insert(schema.projects)
    .values({
      workspaceId: ws.id,
      slug: `lifecycle-${tag}`,
      name: `Lifecycle ${tag}`,
      repoFullName: "acme/lifecycle",
      ownerTeam: "data",
    })
    .returning();
  const [conn] = await db
    .insert(schema.connections)
    .values({
      workspaceId: ws.id,
      slug: `lifecycle-${tag}`,
      name: `lifecycle-${tag}`,
      type: "DuckDB",
      account: "local file",
      authMethod: "None",
      secretArn: "local://duckdb",
      details: { type: "DuckDB", database: "" },
    })
    .returning();
  if (!project || !conn) throw new Error("could not create the fixture project");
  const [prod, preview] = await db
    .insert(schema.environments)
    .values([
      {
        workspaceId: ws.id,
        projectId: project.id,
        slug: "prod",
        name: "Production",
        kind: "production" as const,
        connectionId: conn.id,
        schema: "analytics",
        threads: 4,
      },
      {
        workspaceId: ws.id,
        projectId: project.id,
        slug: "preview",
        name: "Preview",
        kind: "staging" as const,
        connectionId: conn.id,
        schema: "preview_{number}",
        threads: 4,
        contributesToLineage: false,
      },
    ])
    .returning();
  if (!prod || !preview) throw new Error("could not create the fixture environments");
  const [job] = await db
    .insert(schema.jobs)
    .values([
      {
        workspaceId: ws.id,
        projectId: project.id,
        slug: "build",
        name: "Build",
        environmentId: prod.id,
        commands: ["dbt build"],
        threads: 2,
        timeout: "90 min",
      },
      {
        workspaceId: ws.id,
        projectId: project.id,
        slug: "probe",
        name: "Probe 1.9",
        environmentId: preview.id,
        commands: ["dbt build"],
        dbtVersion: "1.9",
      },
    ])
    .returning();
  if (!job) throw new Error("could not create the fixture jobs");
  const secretRef = `starfield/local/${ws.id}/env-lifecycle-${tag}`;
  await storeSecret(secretRef, { value: "lifecycle-secret-value" });
  await db.insert(schema.projectEnvVars).values([
    { workspaceId: ws.id, projectId: project.id, key: "PLAIN", value: "visible" },
    { workspaceId: ws.id, projectId: project.id, key: "API_KEY", value: secretRef, secret: true },
  ]);
  fx = { workspaceId: ws.id, project, connectionId: conn.id, prod, preview, job, secretRef };
  const login = await user("/api/auth/dev-login", post({ email: "uma@acme.com" }));
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  if (cookie && !cookies.includes(cookie)) cookies.push(cookie);
});

afterAll(async () => {
  if (!fx) return;
  const db = getSystemDb();
  // Everything under the project goes with it (project_id cascades).
  await db.delete(schema.projects).where(eq(schema.projects.id, fx.project.id));
  await db.delete(schema.connections).where(eq(schema.connections.id, fx.connectionId));
  await deleteSecret(fx.secretRef);
});

describe("starting and stopping runs", () => {
  it("numbers runs started at the same moment one after the other", async () => {
    if (!fx) return;
    const started = await Promise.all(
      Array.from({ length: 5 }, () =>
        user(`${base()}/runs`, post({ jobId: "build", environmentSlug: "prod" })),
      ),
    );
    expect(started.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    const numbers = await Promise.all(
      started.map(async (r) => ((await r.json()) as { number: number }).number),
    );
    expect(new Set(numbers).size).toBe(5);
    // Nothing should claim them: they only had to be numbered.
    await getSystemDb()
      .update(schema.runs)
      .set({ status: "cancelled" })
      .where(and(eq(schema.runs.projectId, fx.project.id), eq(schema.runs.status, "queued")));
  });

  it("refuses Run now in an environment that does not exist", async () => {
    if (!fx) return;
    const res = await user(`${base()}/runs`, post({ jobId: "build", environmentSlug: "nope" }));
    expect(res.status).toBe(404);
  });

  it("refuses to run a probe on another dbt line where lineage is recorded", async () => {
    if (!fx) return;
    const res = await user(`${base()}/runs`, post({ jobId: "probe", environmentSlug: "prod" }));
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/lineage/);
  });

  it("does not cancel a run that has already finished", async () => {
    if (!fx) return;
    const { run } = await heldRun({ status: "succeeded", result: "3 models · 2 tests" });
    const res = await user(`${base()}/runs/run_${run.number}/actions`, post({ action: "cancel" }));
    expect(res.status).toBe(409);
    const [after] = await getSystemDb()
      .select()
      .from(schema.runs)
      .where(eq(schema.runs.id, run.id));
    expect(after?.status).toBe("succeeded");
    expect(after?.result).toBe("3 models · 2 tests");
  });

  it("counts only runs in the selected range in the summary", async () => {
    if (!fx) return;
    const old = new Date(Date.now() - 40 * 86_400_000);
    await heldRun({ status: "succeeded", createdAt: old, startedAt: old });
    const page = (await (await user(`${base()}/runs?env=prod&range=7d`)).json()) as {
      total: number;
      stats: { count: number };
    };
    // The table still pages every run; the summary counts the last 7 days only.
    expect(page.stats.count).toBeLessThan(page.total);
  });
});

describe("what the runner is sent", () => {
  it("resolves the schema, secret variables, threads and timeout into the spec", async () => {
    if (!fx) return;
    const { run } = await heldRun({ environmentId: fx.preview.id });
    const spec = await withTenant(fx.workspaceId, () => buildSpec(run.id));
    expect(spec.environment.schema).toBe(`preview_${run.number}`);
    // The profile dbt reads names the same schema, not the template.
    expect(spec.environment.profile.schema).toBe(`preview_${run.number}`);
    expect(spec.environment.threads).toBe(2);
    expect(spec.environment.profile.threads).toBe(2);
    expect(spec.timeoutSeconds).toBe(90 * 60);
    expect(spec.envVars).toEqual({ PLAIN: "visible", API_KEY: "lifecycle-secret-value" });
    // The runner masks these values in every log line it stores.
    expect(spec.secretEnvKeys).toEqual(["API_KEY"]);
  });

  it("fails the spec when a secret variable has no value", async () => {
    if (!fx) return;
    const { run } = await heldRun();
    const [v] = await getSystemDb()
      .insert(schema.projectEnvVars)
      .values({
        workspaceId: fx.workspaceId,
        projectId: fx.project.id,
        key: "MISSING",
        value: `starfield/local/${fx.workspaceId}/env-missing-${tag}`,
        secret: true,
      })
      .returning();
    try {
      await expect(withTenant(fx.workspaceId, () => buildSpec(run.id))).rejects.toThrow(
        /MISSING has no value/,
      );
    } finally {
      if (v)
        await getSystemDb().delete(schema.projectEnvVars).where(eq(schema.projectEnvVars.id, v.id));
    }
  });

  it("reads a job's timeout", () => {
    expect(timeoutSeconds("45 min")).toBe(2700);
    expect(timeoutSeconds("2 h")).toBe(7200);
    expect(timeoutSeconds("90m")).toBe(5400);
    expect(timeoutSeconds("")).toBeNull();
    expect(timeoutSeconds("soon")).toBeNull();
  });
});

describe("what a run's results change", () => {
  it("links tests to their model from the manifest and starts their history empty", async () => {
    if (!fx) return;
    const { runner, path } = await heldRun();
    const name = "not_null_stg_orders_order_id";
    expect(
      (
        await runner(
          `${path}/results`,
          post({
            step: 4,
            nodes: [
              node({
                uniqueId: `test.acme_analytics.${name}.100004`,
                type: "test",
                name,
                status: "pass",
              }),
            ],
          }),
        )
      ).status,
    ).toBe(200);
    expect((await testRow(name))?.history).toBe(".............g");
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const manifest = readFileSync(
      resolve(__dirname, "../lib/__fixtures__/manifest.acme.json"),
      "utf8",
    );
    const upload = await runner(`${path}/artifacts/manifest.json`, {
      method: "POST",
      body: manifest,
    });
    expect(upload.status).toBe(200);
    // The name says "null_stg"; the manifest says which model it checks.
    expect((await testRow(name))?.model).toBe("stg_orders");
  });

  it("leaves a test's status and its open issue alone when the test was skipped", async () => {
    if (!fx) return;
    const name = `unique_orders_id_${tag}`;
    const uniqueId = `test.acme_analytics.${name}.1`;
    const first = await heldRun();
    await first.runner(
      `${first.path}/results`,
      post({
        step: 4,
        nodes: [node({ uniqueId, type: "test", name, status: "fail", failures: 3 })],
      }),
    );
    await first.runner(
      `${first.path}/finish`,
      post({ status: "failed", summary: "1 test failed" }),
    );
    await drainAlertEvaluations();
    expect((await testRow(name))?.status).toBe("fail");
    expect((await issueRow(`test:${name}`))?.status).toBe("open");

    const second = await heldRun();
    await second.runner(
      `${second.path}/results`,
      post({ step: 4, nodes: [node({ uniqueId, type: "test", name, status: "skipped" })] }),
    );
    await second.runner(
      `${second.path}/finish`,
      post({ status: "failed", summary: "model failed" }),
    );
    await drainAlertEvaluations();
    expect((await testRow(name))?.status).toBe("fail");
    expect((await issueRow(`test:${name}`))?.status).toBe("open");
  });

  it("does not change the project's tests or sources from a build that records no lineage", async () => {
    if (!fx) return;
    const name = `not_null_ci_only_${tag}`;
    const uniqueId = `test.acme_analytics.${name}.1`;
    const prod = await heldRun();
    await prod.runner(
      `${prod.path}/results`,
      post({ step: 4, nodes: [node({ uniqueId, type: "test", name, status: "pass" })] }),
    );
    const before = await testRow(name);
    expect(before?.status).toBe("pass");
    // A preview (or CI) build of a branch where the test fails: its own results are kept...
    const preview = await heldRun({ environmentId: fx.preview.id });
    const source = `stripe_${tag}.payments`;
    await preview.runner(
      `${preview.path}/results`,
      post({
        step: 4,
        nodes: [
          node({ uniqueId, type: "test", name, status: "fail", failures: 9 }),
          node({
            uniqueId: `source.acme_analytics.${source}`,
            type: "source",
            name: source,
            status: "error",
          }),
        ],
      }),
    );
    const kept = await getSystemDb()
      .select()
      .from(schema.runResults)
      .where(eq(schema.runResults.runId, preview.run.id));
    expect(kept).toHaveLength(2);
    // ...but the project's test and source state is what production last said.
    const after = await testRow(name);
    expect(after?.status).toBe("pass");
    expect(after?.history).toBe(before?.history);
    const [created] = await getSystemDb()
      .select()
      .from(schema.sources)
      .where(and(eq(schema.sources.projectId, fx.project.id), eq(schema.sources.name, source)));
    expect(created).toBeUndefined();
  });

  it("creates a source the first time dbt reports its freshness", async () => {
    if (!fx) return;
    const source = `shop_${tag}.orders`;
    const { runner, path } = await heldRun();
    const res = await runner(
      `${path}/results`,
      post({
        step: 4,
        nodes: [
          node({
            uniqueId: `source.acme_analytics.${source}`,
            type: "source",
            name: source,
            status: "warn",
            freshnessMinutes: 150,
            maxLoadedAt: new Date(Date.now() - 150 * 60_000).toISOString(),
          }),
        ],
      }),
    );
    expect(res.status).toBe(200);
    const [created] = await getSystemDb()
      .select()
      .from(schema.sources)
      .where(and(eq(schema.sources.projectId, fx.project.id), eq(schema.sources.name, source)));
    expect(created?.lagMinutes).toBe(150);
    expect(created?.history).toBe(`${".".repeat(23)}w`);
  });

  it("keeps each source's freshness rules from dbt, so Home agrees with dbt's status", async () => {
    if (!fx) return;
    const projectId = fx.project.id;
    const source = `shop_${tag}.payments`;
    const report = async (minutes: number, rules: { warnAfter?: string; errorAfter?: string }) => {
      const { runner, path } = await heldRun();
      const res = await runner(
        `${path}/results`,
        post({
          step: 4,
          nodes: [
            node({
              uniqueId: `source.acme_analytics.${source}`,
              type: "source",
              name: source,
              status: "warn",
              freshnessMinutes: minutes,
              ...rules,
            }),
          ],
        }),
      );
      expect(res.status).toBe(200);
      const [row] = await getSystemDb()
        .select({ warnAfter: schema.sources.warnAfter, errorAfter: schema.sources.errorAfter })
        .from(schema.sources)
        .where(and(eq(schema.sources.projectId, projectId), eq(schema.sources.name, source)));
      return row;
    };
    // Stale after 30 minutes in dbt: the new source must not keep the 2h default.
    expect(await report(45, { warnAfter: "30m", errorAfter: "6h" })).toEqual({
      warnAfter: "30m",
      errorAfter: "6h",
    });
    // A later change to the rules in the project follows on the next result.
    expect(await report(50, { warnAfter: "40m", errorAfter: "1d" })).toEqual({
      warnAfter: "40m",
      errorAfter: "1d",
    });
    // A result without rules (none configured, or an older runner) leaves the saved ones.
    expect(await report(55, {})).toEqual({ warnAfter: "40m", errorAfter: "1d" });
  });

  it("records a model's last build from the last step that built it", async () => {
    if (!fx) return;
    const db = getSystemDb();
    await db
      .insert(schema.models)
      .values({
        workspaceId: fx.workspaceId,
        projectId: fx.project.id,
        name: "orders",
        uniqueId: "model.acme_analytics.orders",
      })
      .onConflictDoNothing();
    const { runner, path } = await heldRun();
    const orders = { uniqueId: "model.acme_analytics.orders", type: "model", name: "orders" };
    await runner(
      `${path}/results`,
      post({ step: 3, nodes: [node({ ...orders, status: "error" })] }),
    );
    await runner(
      `${path}/results`,
      post({ step: 4, nodes: [node({ ...orders, status: "success", rows: 12 })] }),
    );
    await runner(`${path}/finish`, post({ status: "succeeded", summary: "1 model" }));
    const [model] = await db
      .select()
      .from(schema.models)
      .where(and(eq(schema.models.projectId, fx.project.id), eq(schema.models.name, "orders")));
    expect(model?.lastStatus).toBe("success");
    expect(model?.lastRows).toBe(12);
  });

  it("sends the heartbeat for a scheduled run that succeeded", async () => {
    if (!fx) return;
    const log = vi.spyOn(console, "log");
    try {
      const { runner, path } = await heldRun({ kind: "scheduled" });
      await runner(`${path}/finish`, post({ status: "succeeded", summary: "0 models" }));
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('"ScheduledRunSucceeded":1'))).toBe(true);
      expect(lines.some((l) => l.includes('"Outcome":"success"'))).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it("refuses a write about a run once it has finished", async () => {
    if (!fx) return;
    const { runner, path } = await heldRun();
    // A slow upload and the finish arrive together: whichever goes second sees the other.
    const [upload, finish] = await Promise.all([
      runner(`${path}/logs`, post({ step: 1, lines: [] })),
      runner(`${path}/finish`, post({ status: "succeeded", summary: "done" })),
    ]);
    expect(finish.status).toBe(200);
    expect([200, 401]).toContain(upload.status);
    expect((await runner(`${path}/logs`, post({ step: 1, lines: [] }))).status).toBe(401);
  });

  it("keeps the artifact record when the manifest cannot be ingested", async () => {
    if (!fx) return;
    const { runner, path, run } = await heldRun();
    // Valid JSON, but a node whose name breaks the insert: ingestion fails, the upload does not.
    const manifest = JSON.stringify({
      metadata: { dbt_version: "1.12.0" },
      nodes: {
        "model.p.bad": { resource_type: "model", name: "bad\u0000name", depends_on: { nodes: [] } },
      },
      sources: {},
    });
    const res = await runner(`${path}/artifacts/manifest.json`, { method: "POST", body: manifest });
    expect(res.status).toBe(200);
    const artifacts = await getSystemDb()
      .select()
      .from(schema.artifacts)
      .where(eq(schema.artifacts.runId, run.id));
    expect(artifacts.map((a) => a.name)).toContain("manifest.json");
  });
});

describe("lineage", () => {
  it("ingests a manifest with two nodes of one name", async () => {
    if (!fx) return;
    const project = fx.project;
    const model = (version: number) => ({
      resource_type: "model",
      name: "dim_customers",
      version,
      original_file_path: `models/dim_customers_v${version}.sql`,
      depends_on: { nodes: [] },
      config: { materialized: "table" },
    });
    const parsed = parseManifest({
      metadata: { dbt_version: "1.12.0" },
      nodes: {
        "model.p.dim_customers.v1": model(1),
        "model.p.dim_customers.v2": model(2),
      },
      sources: {},
    });
    expect(parsed.nodes.filter((n) => n.name === "dim_customers")).toHaveLength(2);
    const result = await withTenant(fx.workspaceId, () =>
      ingestManifest({
        workspaceId: fx?.workspaceId ?? "",
        projectId: project.id,
        parsed,
        authoritative: false,
      }),
    );
    expect(result.upserted).toBe(1);
  });
});

describe("alerts", () => {
  it("records failures of two runs that arrive together on one issue", async () => {
    if (!fx) return;
    const name = `not_null_race_${tag}`;
    const uniqueId = `test.acme_analytics.${name}.1`;
    const runs = await Promise.all([heldRun(), heldRun()]);
    for (const { runner, path } of runs) {
      await runner(
        `${path}/results`,
        post({
          step: 4,
          nodes: [node({ uniqueId, type: "test", name, status: "fail", failures: 1 })],
        }),
      );
      await runner(`${path}/finish`, post({ status: "failed", summary: "1 test failed" }));
    }
    await drainAlertEvaluations();
    expect((await issueRow(`test:${name}`))?.count).toBe(2);
  });

  it("opens and resolves issues only from builds that record lineage", async () => {
    if (!fx) return;
    const name = `unique_preview_${tag}`;
    const uniqueId = `test.acme_analytics.${name}.1`;
    const build = async (environmentId: string, status: string) => {
      const { runner, path } = await heldRun({ environmentId });
      await runner(
        `${path}/results`,
        post({ step: 4, nodes: [node({ uniqueId, type: "test", name, status, failures: 1 })] }),
      );
      await runner(
        `${path}/finish`,
        post({ status: status === "fail" ? "failed" : "succeeded", summary: "" }),
      );
      await drainAlertEvaluations();
    };
    // A failing preview build of a branch opens nothing...
    await build(fx.preview.id, "fail");
    expect(await issueRow(`test:${name}`)).toBeNull();
    // ...a failing production build does...
    await build(fx.prod.id, "fail");
    expect((await issueRow(`test:${name}`))?.status).toBe("open");
    // ...and a passing preview build does not resolve it.
    await build(fx.preview.id, "pass");
    expect((await issueRow(`test:${name}`))?.status).toBe("open");
  });

  it("sends nothing for a muted issue, whatever the rule's throttle", async () => {
    if (!fx) return;
    const db = getSystemDb();
    const name = `accepted_values_muted_${tag}`;
    const uniqueId = `test.acme_analytics.${name}.1`;
    const channelSlug = `lifecycle-${tag}`;
    await db.insert(schema.channels).values({
      workspaceId: fx.workspaceId,
      slug: channelSlug,
      name: "alerts@acme.com",
      kind: "email",
    });
    await db.insert(schema.alertRules).values({
      workspaceId: fx.workspaceId,
      projectId: fx.project.id,
      slug: `every-failure-${tag}`,
      name: "Every failure",
      event: "test_failed",
      throttle: "none",
      channelIds: [channelSlug],
    });
    const fail = async () => {
      const { runner, path, run } = await heldRun();
      await runner(
        `${path}/results`,
        post({
          step: 4,
          nodes: [node({ uniqueId, type: "test", name, status: "fail", failures: 1 })],
        }),
      );
      await runner(`${path}/finish`, post({ status: "failed", summary: "1 test failed" }));
      await drainAlertEvaluations();
      return db
        .select()
        .from(schema.alertDeliveries)
        .where(eq(schema.alertDeliveries.runId, run.id));
    };
    expect(await fail()).toHaveLength(1);
    await db
      .update(schema.issues)
      .set({ status: "muted", mutedUntil: new Date(Date.now() + 7 * 86_400_000) })
      .where(
        and(eq(schema.issues.projectId, fx.project.id), eq(schema.issues.key, `test:${name}`)),
      );
    expect(await fail()).toHaveLength(0);
    expect((await issueRow(`test:${name}`))?.count).toBe(2);
  });
});

describe("job statistics", () => {
  it("count every run in the last 30 days, not only the 30 the sparkline shows", async () => {
    if (!fx) return;
    const day = 86_400_000;
    await getSystemDb()
      .insert(schema.runs)
      .values(
        Array.from({ length: 40 }, (_, i) => ({
          workspaceId: fx?.workspaceId ?? "",
          projectId: fx?.project.id ?? "",
          number: nextNumber++,
          jobId: fx?.job.id ?? "",
          jobName: "Build",
          environmentId: fx?.prod.id ?? "",
          status: i % 10 === 0 ? ("failed" as const) : ("succeeded" as const),
          kind: "scheduled" as const,
          trigger: "Scheduled",
          commands: ["dbt build"],
          result: "",
          durationMs: 1000,
          createdAt: new Date(Date.now() - (i + 1) * (day / 2)),
          startedAt: new Date(Date.now() - (i + 1) * (day / 2)),
        })),
      );
    const build = (await (await user(`${base()}/jobs/build`)).json()) as {
      history: string;
      stats: { runs30d: number; failed30d: number };
    };
    expect(build?.history.length).toBeLessThanOrEqual(30);
    expect(build?.stats.runs30d).toBeGreaterThanOrEqual(40);
    expect(build?.stats.failed30d).toBeGreaterThanOrEqual(4);
  });
});

describe("artifact uploads", () => {
  const stream = (chunks: string[]) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch));
        c.close();
      },
    });

  it("buffers a body within the limit", async () => {
    const out = await bufferUpTo(stream(["ab", "cd"]), 10);
    expect(out.bytes?.toString()).toBe("abcd");
  });

  it("hands back a larger body whole, as a stream", async () => {
    const out = await bufferUpTo(stream(["abc", "def", "ghi"]), 4);
    expect(out.bytes).toBeNull();
    if (!out.rest) throw new Error("expected a stream");
    expect(await new Response(out.rest).text()).toBe("abcdefghi");
  });
});
