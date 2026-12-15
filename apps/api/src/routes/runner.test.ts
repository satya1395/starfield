import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { RUNNER_PROTOCOL_CURRENT } from "@starfield/contracts";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { env } from "../env";

/**
 * Runner protocol against DATABASE_URL: trigger local_build through the tenant API, claim it
 * as a DuckDB-capable runner, stream a step/logs/results/artifact, finish, and read it back.
 * Skipped when no database is reachable.
 */
type Spec = {
  runId: string;
  runToken: string;
  number: number;
  steps: { index: number; command: string | null }[];
  environment: { profile: { type?: string } };
};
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
// The shared token claims; everything about a claimed run uses the token the claim handed back.
const withToken =
  (token: string) =>
  (path: string, init: RequestInit = {}, contentType = "application/json") =>
    app.request(path, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "x-runner-protocol": String(RUNNER_PROTOCOL_CURRENT),
        ...(init.body ? { "content-type": contentType } : {}),
      },
    });
const shared = withToken(env.RUNNER_TOKEN);

/**
 * A DuckDB environment whose connection resolves without any secret store (`local://duckdb`),
 * so the claim builds a spec on a Neon branch of dev data where every real connection needs
 * Secrets Manager. Idempotent; owner pool, outside any tenant scope.
 */
async function ensureCiEnvironment() {
  const { and, eq } = await import("drizzle-orm");
  const { getSystemDb, schema } = await import("../db");
  const db = getSystemDb();
  const [ws] = await db
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, "acme-data"))
    .limit(1);
  if (!ws) throw new Error("seed workspace acme-data is missing");
  const [project] = await db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, ws.id), eq(schema.projects.slug, "acme-analytics")))
    .limit(1);
  if (!project) throw new Error("seed project acme-analytics is missing");
  let [cn] = await db
    .select()
    .from(schema.connections)
    .where(and(eq(schema.connections.workspaceId, ws.id), eq(schema.connections.slug, "ci-duckdb")))
    .limit(1);
  if (!cn)
    [cn] = await db
      .insert(schema.connections)
      .values({
        workspaceId: ws.id,
        slug: "ci-duckdb",
        name: "ci-duckdb",
        type: "DuckDB",
        account: "local file",
        authMethod: "None",
        secretArn: "local://duckdb",
        details: { type: "DuckDB", database: "" },
      })
      .returning();
  if (!cn) throw new Error("could not create the ci-duckdb connection");
  const [existing] = await db
    .select({ id: schema.environments.id })
    .from(schema.environments)
    .where(
      and(eq(schema.environments.projectId, project.id), eq(schema.environments.slug, "ci-test")),
    )
    .limit(1);
  if (!existing)
    await db.insert(schema.environments).values({
      workspaceId: ws.id,
      projectId: project.id,
      slug: "ci-test",
      name: "CI test",
      kind: "custom",
      connectionId: cn.id,
      schema: "ci_test",
    });
}

async function dbReachable() {
  try {
    const { getDb } = await import("../db");
    await getDb().execute("select 1");
    return true;
  } catch (e) {
    // A configured test database must work; only an unconfigured one may skip.
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

describe("runner protocol", () => {
  it("rejects a bad token", async () => {
    const res = await app.request("/api/runner/claim", {
      method: "POST",
      headers: { authorization: "Bearer nope", "content-type": "application/json" },
      body: JSON.stringify({ runnerId: "t", adapters: [] }),
    });
    expect(res.status).toBe(401);
  });

  it("refuses an old or unknown runner protocol at claim, not mid-run", async () => {
    // No header = protocol 1, which is retired.
    const v1 = await app.request("/api/runner/claim", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RUNNER_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ runnerId: "old", adapters: [] }),
    });
    expect(v1.status).toBe(426);
    expect(((await v1.json()) as { message: string }).message).toMatch(/serves 2/);
    const future = await app.request("/api/runner/claim", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RUNNER_TOKEN}`,
        "content-type": "application/json",
        "x-runner-protocol": "99",
      },
      body: JSON.stringify({ runnerId: "new", adapters: [] }),
    });
    expect(future.status).toBe(426);
  });

  /**
   * A run that dies on step 1 has no dbt results at all, so the banner's "why" can
   * only come from the ERROR line the clone step logged — or, failing that, from the step's
   * own sub line. Both paths are exercised here.
   */
  it("gives a failed clone step a reason in the banner", { timeout: 180_000 }, async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    await ensureCiEnvironment();
    const login = await user("/api/auth/dev-login", {
      method: "POST",
      body: JSON.stringify({ email: "uma@acme.com" }),
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    if (cookie && !cookies.includes(cookie)) cookies.push(cookie);

    const detailOf = async (id: string) =>
      (await (
        await user(`/api/workspaces/acme-data/projects/acme-analytics/runs/${id}`)
      ).json()) as {
        banner: { tone: string; title: string; body: string };
        steps: { index: number; sub: string; state: string }[];
      };

    /** Trigger a run, claim it as this runner, and hand back the claimed spec. */
    const claimOwnRun = async () => {
      const trigger = await user("/api/workspaces/acme-data/projects/acme-analytics/runs", {
        method: "POST",
        body: JSON.stringify({ jobId: "job_local_build", environmentSlug: "ci-test" }),
      });
      expect(trigger.status).toBe(201);
      const created = (await trigger.json()) as { id: string; number: number };
      for (let i = 0; i < 20; i++) {
        const claim = await shared("/api/runner/claim", {
          method: "POST",
          body: JSON.stringify({ runnerId: "vitest-clone", adapters: ["duckdb"] }),
        });
        if (claim.status === 204) break;
        const s = (await claim.json()) as Spec;
        if (s.number === created.number) return { created, spec: s };
        await withToken(s.runToken)(`/api/runner/runs/${s.runId}/finish`, {
          method: "POST",
          body: JSON.stringify({ status: "cancelled", summary: "drained by test" }),
        });
      }
      throw new Error("could not claim the run this test created");
    };

    // A clone that failed on a missing branch: one ERROR line on step 1, and a sub line.
    {
      const { created, spec } = await claimOwnRun();
      const runner = withToken(spec.runToken);
      const base = `/api/runner/runs/${spec.runId}`;
      const reason = "Clone failed: branch `nope` not found";
      expect(
        (
          await runner(`${base}/logs`, {
            method: "POST",
            body: JSON.stringify({
              step: 1,
              lines: [
                { ts: "10:00:00", level: "INFO", msg: "Cloning github.com/acme/analytics" },
                { ts: "10:00:01", level: "INFO", msg: "fatal: Remote branch nope not found" },
                { ts: "10:00:01", level: "ERROR", msg: reason, hl: true },
              ],
            }),
          })
        ).status,
      ).toBe(200);
      await runner(`${base}/steps/1`, {
        method: "PATCH",
        body: JSON.stringify({ state: "fail", sub: reason, errors: 1, seconds: 2 }),
      });
      await runner(`${base}/finish`, {
        method: "POST",
        body: JSON.stringify({ status: "failed", summary: reason }),
      });
      const d = await detailOf(created.id);
      expect(d.banner.tone).toBe("err");
      // The clone step has no command, so the title must not claim an exit code.
      expect(d.banner.title).toContain("Clone repository failed");
      expect(d.banner.title).not.toContain("exited with code");
      expect(d.banner.body).toBe(reason);
      expect(d.steps.find((s) => s.index === 1)?.sub).toBe(reason);
    }

    // The same failure from a runner that streamed no ERROR line: the sub still answers "why".
    {
      const { created, spec } = await claimOwnRun();
      const runner = withToken(spec.runToken);
      const base = `/api/runner/runs/${spec.runId}`;
      const reason = "Clone failed: repository not found or the App has no access";
      await runner(`${base}/steps/1`, {
        method: "PATCH",
        body: JSON.stringify({ state: "fail", sub: reason, errors: 1, seconds: 2 }),
      });
      await runner(`${base}/finish`, {
        method: "POST",
        body: JSON.stringify({ status: "failed", summary: "failed at step 1 of 6" }),
      });
      const d = await detailOf(created.id);
      expect(d.banner.body).toBe(reason);
    }
  });

  it("claims, streams and finishes a run", { timeout: 180_000 }, async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    await ensureCiEnvironment();
    const login = await user("/api/auth/dev-login", {
      method: "POST",
      body: JSON.stringify({ email: "uma@acme.com" }),
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    if (cookie) cookies.push(cookie);
    const trigger = await user("/api/workspaces/acme-data/projects/acme-analytics/runs", {
      method: "POST",
      body: JSON.stringify({ jobId: "job_local_build", environmentSlug: "ci-test" }),
    });
    expect(trigger.status).toBe(201);
    const created = (await trigger.json()) as { id: string; number: number; status: string };
    expect(created.status).toBe("queued");

    // A Snowflake-only runner must not claim a DuckDB run; a DuckDB runner claims the oldest queued run.
    let spec: Spec | null = null;
    for (let i = 0; i < 20; i++) {
      const claim = await shared("/api/runner/claim", {
        method: "POST",
        body: JSON.stringify({ runnerId: "vitest", adapters: ["duckdb"] }),
      });
      if (claim.status === 204) break;
      const s = (await claim.json()) as Spec;
      if (s.number === created.number) {
        spec = s;
        break;
      }
      // Some other queued run: finish it so the queue drains.
      if (s)
        await withToken(s.runToken)(`/api/runner/runs/${s.runId}/finish`, {
          method: "POST",
          body: JSON.stringify({ status: "cancelled", summary: "drained by test" }),
        });
    }
    expect(spec?.number).toBe(created.number);
    if (!spec) return;
    expect(spec.environment.profile.type).toBe("duckdb");
    expect(spec.steps[0]?.command).toBeNull();
    expect(spec.runToken.length).toBeGreaterThan(30);

    const base = `/api/runner/runs/${spec.runId}`;
    const runner = withToken(spec.runToken);
    // After the claim, the shared token is worthless for this run.
    expect((await shared(`${base}/heartbeat`, { method: "POST", body: "{}" })).status).toBe(401);
    expect(
      (
        await runner(`${base}/steps/1`, {
          method: "PATCH",
          body: JSON.stringify({ state: "pass", sub: "acme/analytics @ main", seconds: 1 }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await runner(`${base}/steps/4`, { method: "PATCH", body: JSON.stringify({ state: "run" }) }))
        .status,
    ).toBe(200);
    expect(
      (
        await runner(`${base}/logs`, {
          method: "POST",
          body: JSON.stringify({
            step: 4,
            lines: [
              { ts: "10:00:00", level: "INFO", msg: "Running with dbt=1.9.11" },
              {
                ts: "10:00:01",
                level: "INFO",
                msg: "1 of 2 OK created sql table model main.orders [OK in 0.1s]",
                routine: true,
              },
              {
                ts: "10:00:02",
                level: "WARN",
                msg: "2 of 2 WARN 2 not_null_orders_customer_id [WARN 2 in 0.1s]",
                hl: true,
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await runner(`${base}/results`, {
          method: "POST",
          body: JSON.stringify({
            step: 4,
            nodes: [
              {
                uniqueId: "model.acme_analytics.orders",
                type: "model",
                name: "orders",
                status: "success",
                executionMs: 120,
                rows: 12,
                failures: null,
                message: "OK",
              },
              {
                uniqueId: "test.acme_analytics.not_null_orders_customer_id.abc",
                type: "test",
                name: "not_null_orders_customer_id",
                status: "warn",
                executionMs: 40,
                rows: null,
                failures: 2,
                message: "Got 2 results",
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await runner(
          `${base}/artifacts/run_results.json`,
          { method: "POST", body: JSON.stringify({ results: [] }) },
          "application/json",
        )
      ).status,
    ).toBe(200);
    // The manifest dbt wrote: ingested into `models` as it lands, so Lineage is built from it.
    const manifest = readFileSync(
      resolve(__dirname, "../lib/__fixtures__/manifest.acme.json"),
      "utf8",
    );
    const upload = await runner(
      `${base}/artifacts/manifest.json`,
      { method: "POST", body: manifest },
      "application/json",
    );
    expect(upload.status).toBe(200);
    const hb = (await (
      await runner(`${base}/heartbeat`, { method: "POST", body: "{}" })
    ).json()) as { cancelRequested: boolean };
    expect(hb.cancelRequested).toBe(false);
    expect(
      (
        await runner(`${base}/finish`, {
          method: "POST",
          body: JSON.stringify({ status: "warning", summary: "1 model · 1 test · 1 warning" }),
        })
      ).status,
    ).toBe(200);
    // The run's token died with the run.
    expect((await runner(`${base}/heartbeat`, { method: "POST", body: "{}" })).status).toBe(401);

    const detail = await user(
      `/api/workspaces/acme-data/projects/acme-analytics/runs/${created.id}`,
    );
    expect(detail.status).toBe(200);
    const d = (await detail.json()) as {
      run: { status: string };
      counts: { models: number; tests: number };
    };
    expect(d.run.status).toBe("warning");
    expect(d.counts.models).toBeGreaterThan(0);

    // Models, tests and artifacts load per tab, not with the detail payload.
    const runBase = `/api/workspaces/acme-data/projects/acme-analytics/runs/${created.id}`;
    const models = (await (await user(`${runBase}/models`)).json()) as {
      rows: { name: string }[];
    };
    expect(models.rows.map((m) => m.name)).toContain("orders");
    const tests = (await (await user(`${runBase}/tests`)).json()) as {
      rows: { name: string; kind: string }[];
    };
    expect(tests.rows.find((t) => t.name === "not_null_orders_customer_id")?.kind).toBe("warn");
    const artifacts = (await (await user(`${runBase}/artifacts`)).json()) as {
      rows: { name: string; url?: string }[];
    };
    expect(artifacts.rows.find((a) => a.name === "run_results.json")?.url).toContain(
      "/artifacts/run_results.json",
    );
    const logs = (await (
      await user(`/api/workspaces/acme-data/projects/acme-analytics/runs/${created.id}/logs?step=4`)
    ).json()) as { entries: unknown[] };
    expect(logs.entries.length).toBeGreaterThanOrEqual(2);

    // Lineage and Model detail read what that run produced: its manifest and its results.
    const projectBase = "/api/workspaces/acme-data/projects/acme-analytics";
    const lineage = (await (await user(`${projectBase}/lineage?env=ci-test`)).json()) as {
      nodes: { id: string; kind: string; rows: number | null; status: string }[];
      edges: { from: string; to: string }[];
      lastRun: { number: number } | null;
    };
    expect(lineage.lastRun?.number).toBe(created.number);
    expect(lineage.nodes.find((n) => n.id === "orders")).toMatchObject({
      kind: "model",
      rows: 12,
      status: "ok",
    });
    expect(lineage.nodes.find((n) => n.id === "raw_orders")?.kind).toBe("seed");
    expect(lineage.edges).toContainEqual({ from: "stg_payments", to: "orders" });
    const orders = (await (await user(`${projectBase}/models/orders?env=ci-test`)).json()) as {
      path: string;
      decision: { run: { number: number } | null };
      history: { number: number; status: string }[];
    };
    expect(orders.path).toBe("models/marts/orders.sql");
    expect(orders.decision.run?.number).toBe(created.number);
    expect(orders.history.at(-1)).toEqual({ number: created.number, status: "ok" });
    // The finish handler stamped the last build on the row the SQL tab reports provenance from.
    const sqlTab = (await (await user(`${projectBase}/models/orders/sql`)).json()) as {
      source: string;
      run: { number: number } | null;
    };
    expect(sqlTab.source).toContain("ref('stg_orders')");
    expect(sqlTab.run?.number).toBe(created.number);
  });
});
