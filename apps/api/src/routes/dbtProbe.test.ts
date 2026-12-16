import { dbtVersionOf, JobDetail, RUNNER_PROTOCOL_CURRENT, RunSpec } from "@starfield/contracts";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "../app";
import { getSystemDb, schema } from "../db";
import { env } from "../env";

/**
 * The upgrade probe (docs/RELEASES.md rule 4) against TEST_DATABASE_URL: a job may build
 * on a dbt line other than the project's pin, but only into an environment that does not
 * contribute to the project's lineage, and never on a pull request. Rows are namespaced `probe-`
 * / `probe+` and removed in afterAll.
 */
const app = createApp();

const OWNER = "probe+owner@acme.com";
const SLUG = "probe-app";
const PROJECT = "probe-analytics";
/** The project's pin, and the line a probe job builds with instead. */
const PIN = "1.12" as const;
const OTHER_LINE = "1.11" as const;
const ApiError = z.object({ message: z.string() });

let reachable = false;
let workspaceId = "";
let projectId = "";
let prodEnvId = "";
let probeEnvId = "";

function session() {
  const jar = new Map<string, string>();
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await app.request(path, {
      ...init,
      headers: {
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    for (const set of res.headers.getSetCookie()) {
      const [name, value = ""] = (set.split(";")[0] as string).split("=");
      if (!name) continue;
      if (value === "") jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
  return {
    call,
    async signIn(email: string) {
      const res = await call("/api/auth/dev-login", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      if (res.status !== 200) throw new Error(`dev-login ${email} failed: ${res.status}`);
    },
  };
}
const s = session();

const jobBody = (over: Record<string, unknown> = {}) => ({
  name: "Nightly",
  description: "",
  commands: ["dbt build"],
  trigger: "daily",
  cron: "0 6 * * *",
  environmentSlug: "probe",
  notifyChannelIds: [],
  generateDocs: false,
  defer: false,
  threads: 8,
  timeout: "1h",
  dbtVersion: null,
  ...over,
});

const createJob = (body: Record<string, unknown>) =>
  s.call(`/api/workspaces/${SLUG}/projects/${PROJECT}/jobs`, {
    method: "POST",
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  try {
    await getSystemDb().execute("select 1");
    reachable = true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    reachable = false;
    return;
  }
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, SLUG));
  await db.delete(schema.users).where(inArray(schema.users.email, [OWNER]));
  await db.insert(schema.users).values([{ email: OWNER, name: "Probe Owner" }]);
  await s.signIn(OWNER);
  const created = await s.call("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({ name: SLUG, slug: SLUG, timezone: "UTC", joinPolicy: "invite" }),
  });
  if (created.status !== 201) throw new Error(`workspace ${SLUG} failed: ${created.status}`);
  const [ws] = await db
    .update(schema.workspaces)
    .set({ plan: "team" })
    .where(eq(schema.workspaces.slug, SLUG))
    .returning();
  workspaceId = ws?.id as string;
  const [project] = await db
    .insert(schema.projects)
    .values({
      workspaceId,
      slug: PROJECT,
      name: PROJECT,
      repoFullName: "acme/probe-analytics",
      ownerTeam: "data-team",
      dbtVersion: PIN,
    })
    .returning();
  projectId = project?.id as string;
  // DuckDB resolves without any secret store, so a claim can build a spec here.
  const [conn] = await db
    .insert(schema.connections)
    .values({
      workspaceId,
      slug: "probe-duck",
      name: "probe-duck",
      type: "DuckDB",
      account: "local file",
      authMethod: "None",
      secretArn: "local://duckdb",
      details: { type: "DuckDB", database: "" },
    })
    .returning();
  const envs = await db
    .insert(schema.environments)
    .values([
      {
        workspaceId,
        projectId,
        slug: "prod",
        name: "Prod",
        kind: "production",
        connectionId: conn?.id as string,
        schema: "analytics",
        contributesToLineage: true,
      },
      {
        workspaceId,
        projectId,
        slug: "probe",
        name: "Upgrade probe",
        kind: "custom",
        connectionId: conn?.id as string,
        schema: "probe",
        contributesToLineage: false,
      },
      {
        workspaceId,
        projectId,
        slug: "ci",
        name: "CI",
        kind: "ci",
        connectionId: conn?.id as string,
        schema: "pr_{number}",
        contributesToLineage: false,
      },
    ])
    .returning();
  prodEnvId = envs.find((e) => e.slug === "prod")?.id as string;
  probeEnvId = envs.find((e) => e.slug === "probe")?.id as string;
});

afterAll(async () => {
  if (!reachable) return;
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, SLUG));
  await db.delete(schema.users).where(inArray(schema.users.email, [OWNER]));
});

describe("a job on another dbt line", () => {
  it("is refused on an environment that contributes to lineage", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await createJob(jobBody({ environmentSlug: "prod", dbtVersion: OTHER_LINE }));
    expect(res.status).toBe(400);
    const { message } = ApiError.parse(await res.json());
    expect(message).toBe(
      "A job on another dbt line must build into an environment that does not contribute to " +
        "lineage, or a build from that version would overwrite the project's models. Turn off " +
        "'Contributes to lineage' on Prod or pick another environment.",
    );
  });

  it("is stored on a non-contributing environment and reported on the job", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await createJob(
      jobBody({ name: "Probe build", environmentSlug: "probe", dbtVersion: OTHER_LINE }),
    );
    expect(res.status).toBe(201);
    const created = JobDetail.parse(await res.json());
    expect(created.dbtVersion).toBe(OTHER_LINE);
    expect(created.resolvedDbtVersion).toBe(dbtVersionOf(OTHER_LINE));

    const detail = JobDetail.parse(
      await (await s.call(`/api/workspaces/${SLUG}/projects/${PROJECT}/jobs/${created.id}`)).json(),
    );
    expect(detail.dbtVersion).toBe(OTHER_LINE);
    expect(detail.resolvedDbtVersion).toBe(dbtVersionOf(OTHER_LINE));
  });

  it("stores no override when the line asked for is the project's own pin", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await createJob(jobBody({ name: "Same line", dbtVersion: PIN }));
    expect(res.status).toBe(201);
    const created = JobDetail.parse(await res.json());
    expect(created.dbtVersion).toBeNull();
    expect(created.resolvedDbtVersion).toBe(dbtVersionOf(PIN));
    const [row] = await getSystemDb()
      .select({ dbtVersion: schema.jobs.dbtVersion })
      .from(schema.jobs)
      .where(eq(schema.jobs.slug, created.id));
    expect(row?.dbtVersion).toBeNull();
  });

  it("is refused on a pull-request job", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await createJob(
      jobBody({
        name: "PR probe",
        trigger: "pr",
        cron: null,
        environmentSlug: "ci",
        dbtVersion: OTHER_LINE,
      }),
    );
    expect(res.status).toBe(400);
    const { message } = ApiError.parse(await res.json());
    expect(message).toBe(
      "Pull-request jobs post one check per project; building a pull request on a second dbt " +
        "line needs its own check name and is not available yet.",
    );
  });
});

describe("the environment's lineage flag", () => {
  it("cannot be turned off on production", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/workspaces/${SLUG}/projects/${PROJECT}/environments/prod`, {
      method: "PUT",
      body: JSON.stringify({
        name: "Prod",
        kind: "production",
        connectionId: "probe-duck",
        schema: "analytics",
        size: "S",
        threads: 8,
        contributesToLineage: false,
      }),
    });
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).message).toBe(
      "The production environment always contributes to lineage.",
    );
  });

  it("cannot be turned on while a probe job still builds there", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/workspaces/${SLUG}/projects/${PROJECT}/environments/probe`, {
      method: "PUT",
      body: JSON.stringify({
        name: "Upgrade probe",
        kind: "custom",
        connectionId: "probe-duck",
        schema: "probe",
        size: "S",
        threads: 8,
        contributesToLineage: true,
      }),
    });
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).message).toBe(
      "1 job(s) on this environment build on another dbt line; move them first.",
    );
  });

  it("blocks promoting a non-contributing environment to production", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/workspaces/${SLUG}/projects/${PROJECT}/environments/actions`, {
      method: "POST",
      body: JSON.stringify({ action: "set_production", id: "probe" }),
    });
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).message).toBe(
      "The production environment always contributes to lineage.",
    );
    const [still] = await getSystemDb()
      .select({ kind: schema.environments.kind })
      .from(schema.environments)
      .where(eq(schema.environments.id, probeEnvId));
    expect(still?.kind).toBe("custom");
  });
});

// --- what a claimed run builds with -----------------------------------------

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

/** Queues a run of `jobSlug` in `environmentId`, on the owner pool. */
async function queueRun(jobSlug: string | null, environmentId: string, number: number) {
  const db = getSystemDb();
  const [job] = jobSlug
    ? await db.select().from(schema.jobs).where(eq(schema.jobs.slug, jobSlug)).limit(1)
    : [];
  const [run] = await db
    .insert(schema.runs)
    .values({
      workspaceId,
      projectId,
      jobId: job?.id ?? null,
      number,
      jobName: job?.name ?? "build",
      environmentId,
      trigger: "test",
      commands: ["dbt build"],
    })
    .returning();
  return run?.id as string;
}

/** Claims until this run's spec comes back (other queued runs may be ahead of it). */
async function claim(runId: string) {
  for (let i = 0; i < 10; i++) {
    const res = await withToken(env.RUNNER_TOKEN)("/api/runner/claim", {
      method: "POST",
      body: JSON.stringify({ runnerId: "probe-test", adapters: ["duckdb"] }),
    });
    if (res.status === 204) return null;
    const spec = RunSpec.parse(await res.json());
    if (spec.runId === runId) return spec;
  }
  return null;
}

describe("a claimed run", () => {
  it("builds on the job's line and records the exact version it used", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    const [probeJob] = await db
      .select({ slug: schema.jobs.slug })
      .from(schema.jobs)
      .where(eq(schema.jobs.dbtVersion, OTHER_LINE))
      .limit(1);
    const probeRun = await queueRun(probeJob?.slug ?? null, probeEnvId, 101);
    const spec = await claim(probeRun);
    expect(spec?.dbt.line).toBe(OTHER_LINE);
    expect(spec?.dbt.version).toBe(dbtVersionOf(OTHER_LINE));
    const [stored] = await db
      .select({ dbtVersion: schema.runs.dbtVersion })
      .from(schema.runs)
      .where(eq(schema.runs.id, probeRun));
    expect(stored?.dbtVersion).toBe(dbtVersionOf(OTHER_LINE));

    const plainRun = await queueRun(null, prodEnvId, 102);
    const plain = await claim(plainRun);
    expect(plain?.dbt.line).toBe(PIN);
    expect(plain?.dbt.version).toBe(dbtVersionOf(PIN));
  });

  it("leaves models alone when its environment does not contribute to lineage", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    await db.insert(schema.models).values([
      { workspaceId, projectId, name: "orders", uniqueId: "model.probe.orders" },
      { workspaceId, projectId, name: "customers", uniqueId: "model.probe.customers" },
    ]);
    /** Reports one built model, then finishes: the finish is what writes `models`. */
    const build = async (runId: string, node: string) => {
      const spec = await claim(runId);
      if (!spec) throw new Error(`run ${runId} was never claimed`);
      const runner = withToken(spec.runToken);
      const results = await runner(`/api/runner/runs/${runId}/results`, {
        method: "POST",
        body: JSON.stringify({
          step: 1,
          nodes: [
            {
              uniqueId: `model.probe.${node}`,
              type: "model",
              name: node,
              status: "success",
              executionMs: 100,
              rows: 1,
              failures: null,
              message: "",
            },
          ],
        }),
      });
      expect(results.status).toBe(200);
      const finish = await runner(`/api/runner/runs/${runId}/finish`, {
        method: "POST",
        body: JSON.stringify({ status: "succeeded", summary: "ok" }),
      });
      expect(finish.status).toBe(200);
    };

    await build(await queueRun(null, probeEnvId, 103), "orders");
    await build(await queueRun(null, prodEnvId, 104), "customers");
    const rows = await db
      .select({ name: schema.models.name, lastBuiltRunId: schema.models.lastBuiltRunId })
      .from(schema.models)
      .where(eq(schema.models.projectId, projectId));
    expect(rows.find((r) => r.name === "orders")?.lastBuiltRunId).toBeNull();
    expect(rows.find((r) => r.name === "customers")?.lastBuiltRunId).not.toBeNull();
    // A finished run schedules an alert evaluation on the next tick; the global afterEach in
    // test-setup.ts drains it before the workspace is deleted in afterAll.
  });
});

describe("where a trigger may build", () => {
  it("refuses a pull-request job outside the CI environment", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await createJob(
      jobBody({ name: "PR on prod", trigger: "pr", cron: null, environmentSlug: "prod" }),
    );
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).message).toBe(
      "Pull-request jobs build into the CI environment, one schema per pull request; pick CI.",
    );
  });

  it("refuses any other trigger in the CI environment", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await createJob(jobBody({ name: "Nightly on CI", environmentSlug: "ci" }));
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).message).toBe(
      "The CI environment is for pull-request jobs; CI builds one schema per pull request.",
    );
  });

  it("accepts a pull-request job in CI and a merge job in production", async (ctx) => {
    if (!reachable) return ctx.skip();
    const pr = await createJob(
      jobBody({ name: "PR check", trigger: "pr", cron: null, environmentSlug: "ci" }),
    );
    expect(pr.status).toBe(201);
    expect(JobDetail.parse(await pr.json()).trigger).toBe("pr");
    const merge = await createJob(
      jobBody({ name: "Deploy on merge", trigger: "merge", cron: null, environmentSlug: "prod" }),
    );
    expect(merge.status).toBe(201);
    const detail = JobDetail.parse(await merge.json());
    expect(detail.trigger).toBe("merge");
    expect(detail.cron).toBeNull();
  });
});
