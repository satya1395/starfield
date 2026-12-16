import { UpgradeReport } from "@starfield/contracts";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { getSystemDb, schema } from "../db";

/**
 * The upgrade report against TEST_DATABASE_URL. Five nights are written by hand — two
 * clean ones, one that differs, a failed probe and one with nothing to compare against — because
 * the whole endpoint is a comparison of two runs' rows and only real rows can prove it. Rows are
 * namespaced `up-` / `upgrade+` and removed in afterAll.
 */
const app = createApp();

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

const OWNER = "upgrade+owner@acme.com";
const SLUG = "up-report";
const PROJECT = "up-analytics";
const PLAIN_PROJECT = "up-plain";
const base = `/api/workspaces/${SLUG}/projects/${PROJECT}`;

let reachable = false;
const s = session();

/** A run that started `hours` ago; the timeline below is written in hours for readability. */
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

const SHARED_DEPRECATION_BASELINE =
  "12:00:01 The `dbt_utils.current_timestamp` macro is deprecated; see models/util.sql:12";
/** The same warning one night later: another clock, another line number, one group. */
const SHARED_DEPRECATION_PROBE =
  "06:10:44 The `dbt_utils.current_timestamp` macro is deprecated; see models/util.sql:41";
const NEW_DEPRECATION = "06:10:45 Deprecated config `pre-hook` found in models/orders.sql:33";

interface NodeSpec {
  type: "model" | "seed" | "test";
  name: string;
  status: string;
  /** The step that ran it; 1 unless the run executes the node again later. */
  step?: number;
}

const OK_NODES: NodeSpec[] = [
  { type: "model", name: "orders", status: "success" },
  { type: "model", name: "customers", status: "success" },
  { type: "test", name: "not_null_orders_id", status: "pass" },
  { type: "test", name: "unique_orders_id", status: "pass" },
];

async function seed() {
  const db = getSystemDb();
  const created = await s.call("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({ name: SLUG, slug: SLUG, timezone: "UTC", joinPolicy: "invite" }),
  });
  if (created.status !== 201) throw new Error(`workspace ${SLUG} failed: ${created.status}`);
  const [ws] = await db
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, SLUG))
    .limit(1);
  const workspaceId = ws?.id as string;
  await db.update(schema.workspaces).set({ plan: "team" }).where(eq(schema.workspaces.slug, SLUG));

  const [conn] = await db
    .insert(schema.connections)
    .values({
      workspaceId,
      slug: "up-warehouse",
      name: "Up Warehouse",
      type: "Postgres",
      account: "acme",
      authMethod: "password",
    })
    .returning({ id: schema.connections.id });
  const connectionId = conn?.id as string;

  const projects = await db
    .insert(schema.projects)
    .values([
      {
        workspaceId,
        slug: PROJECT,
        name: "Up Analytics",
        repoFullName: "acme/up-analytics",
        ownerTeam: "Data",
        // The project's pin; the probe job below builds on the next line.
        dbtVersion: "1.11",
      },
      {
        workspaceId,
        slug: PLAIN_PROJECT,
        name: "Up Plain",
        repoFullName: "acme/up-plain",
        ownerTeam: "Data",
        dbtVersion: "1.11",
      },
    ])
    .returning({ id: schema.projects.id, slug: schema.projects.slug });
  const projectId = projects.find((p) => p.slug === PROJECT)?.id as string;

  const envs = await db
    .insert(schema.environments)
    .values([
      {
        workspaceId,
        projectId,
        connectionId,
        slug: "prod",
        name: "Production",
        kind: "production",
        schema: "analytics",
        contributesToLineage: true,
      },
      {
        workspaceId,
        projectId,
        connectionId,
        slug: "upgrade",
        name: "Upgrade probe",
        kind: "custom",
        schema: "upgrade_probe",
        contributesToLineage: false,
      },
    ])
    .returning({ id: schema.environments.id, slug: schema.environments.slug });
  const prodEnv = envs.find((e) => e.slug === "prod")?.id as string;
  const probeEnv = envs.find((e) => e.slug === "upgrade")?.id as string;

  const jobs = await db
    .insert(schema.jobs)
    .values([
      {
        workspaceId,
        projectId,
        environmentId: prodEnv,
        slug: "nightly",
        name: "Nightly build",
        commands: ["dbt build"],
        trigger: "daily",
        dbtVersion: null,
      },
      {
        workspaceId,
        projectId,
        environmentId: probeEnv,
        slug: "upgrade-probe",
        name: "Upgrade probe 1.12",
        commands: ["dbt build"],
        trigger: "daily",
        dbtVersion: "1.12",
      },
    ])
    .returning({ id: schema.jobs.id, slug: schema.jobs.slug });
  const nightly = jobs.find((j) => j.slug === "nightly")?.id as string;
  const probeJob = jobs.find((j) => j.slug === "upgrade-probe")?.id as string;

  /** One run, with the nodes it produced and the lines it logged. */
  async function run(spec: {
    number: number;
    probe: boolean;
    status: "succeeded" | "warning" | "failed";
    hours: number;
    nodes: NodeSpec[];
    logs?: string[];
  }) {
    const [row] = await db
      .insert(schema.runs)
      .values({
        workspaceId,
        projectId,
        number: spec.number,
        jobId: spec.probe ? probeJob : nightly,
        jobName: spec.probe ? "Upgrade probe 1.12" : "Nightly build",
        environmentId: spec.probe ? probeEnv : prodEnv,
        status: spec.status,
        trigger: "Scheduler",
        commands: ["dbt build"],
        durationMs: 60_000 + spec.number,
        startedAt: hoursAgo(spec.hours),
        finishedAt: hoursAgo(spec.hours - 1),
        dbtVersion: spec.probe ? "1.12.2" : "1.11.15",
      })
      .returning({ id: schema.runs.id });
    const runId = row?.id as string;
    if (spec.nodes.length)
      await db.insert(schema.runResults).values(
        spec.nodes.map((n) => ({
          workspaceId,
          runId,
          step: n.step ?? 1,
          uniqueId: `${n.type}.up_analytics.${n.name}`,
          type: n.type,
          name: n.name,
          status: n.status,
        })),
      );
    if (spec.logs?.length)
      await db.insert(schema.runLogs).values(
        spec.logs.map((msg, i) => ({
          workspaceId,
          runId,
          step: 1,
          n: i + 1,
          ts: "00:00:00",
          level: "WARN" as const,
          msg,
        })),
      );
    return runId;
  }

  // The timeline, oldest first. Each probe's baseline is the production run just before it.
  // #1 has none: nothing of the project's ran before it.
  await run({ number: 1, probe: true, status: "succeeded", hours: 200, nodes: OK_NODES });
  await run({
    number: 2,
    probe: false,
    status: "succeeded",
    hours: 150,
    nodes: OK_NODES,
    logs: [SHARED_DEPRECATION_BASELINE],
  });
  await run({
    number: 3,
    probe: true,
    status: "warning",
    hours: 148,
    nodes: [
      { type: "model", name: "orders", status: "success" },
      { type: "model", name: "customers", status: "error" },
      { type: "test", name: "not_null_orders_id", status: "pass" },
      { type: "test", name: "unique_orders_id", status: "fail" },
    ],
    logs: [SHARED_DEPRECATION_PROBE, NEW_DEPRECATION],
  });
  await run({ number: 4, probe: false, status: "succeeded", hours: 100, nodes: OK_NODES });
  await run({
    number: 5,
    probe: true,
    status: "failed",
    hours: 98,
    nodes: [
      { type: "model", name: "orders", status: "error" },
      { type: "model", name: "customers", status: "success" },
    ],
  });
  await run({ number: 6, probe: false, status: "succeeded", hours: 50, nodes: OK_NODES });
  await run({ number: 7, probe: true, status: "succeeded", hours: 48, nodes: OK_NODES });
  // A project without tests, seeded twice per run (`dbt seed`, then `dbt build`): the first
  // attempt at the seed failed and the second, the one that counts, worked.
  const untested: NodeSpec[] = [
    { type: "seed", name: "countries", status: "error", step: 1 },
    { type: "seed", name: "countries", status: "success", step: 2 },
    { type: "model", name: "orders", status: "success", step: 2 },
  ];
  await run({ number: 8, probe: false, status: "succeeded", hours: 26, nodes: untested });
  await run({ number: 9, probe: true, status: "succeeded", hours: 24, nodes: untested });
  return workspaceId;
}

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
  await db.insert(schema.users).values({ email: OWNER, name: "Upgrade Owner" });
  await s.signIn(OWNER);
  await seed();
});

afterAll(async () => {
  if (!reachable) return;
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, SLUG));
  await db.delete(schema.users).where(inArray(schema.users.email, [OWNER]));
});

const report = async (path = `${base}/upgrade-report`) => {
  const res = await s.call(path);
  if (res.status !== 200) throw new Error(`${path} → ${res.status} ${await res.text()}`);
  return UpgradeReport.parse(await res.json());
};

describe("the upgrade report", () => {
  it("describes the project's pin and the window", async (ctx) => {
    if (!reachable) return ctx.skip();
    const r = await report();
    expect(r.project).toEqual({
      slug: PROJECT,
      name: "Up Analytics",
      line: "1.11",
      version: "1.11.15",
    });
    expect(r.days).toBe(30);
    expect((await report(`${base}/upgrade-report?days=500`)).days).toBe(90);
    expect((await report(`${base}/upgrade-report?days=1`)).days).toBe(1);
  });

  it("finds the one probe, its line and its environment", async (ctx) => {
    if (!reachable) return ctx.skip();
    const [probe, ...rest] = (await report()).probes;
    expect(rest).toEqual([]);
    expect(probe?.jobId).toBe("upgrade-probe");
    expect(probe?.jobSlug).toBe("upgrade-probe");
    expect(probe?.jobName).toBe("Upgrade probe 1.12");
    expect(probe?.line).toBe("1.12");
    expect(probe?.version).toBe("1.12.3");
    expect(probe?.environmentSlug).toBe("upgrade");
    expect(probe?.environmentName).toBe("Upgrade probe");
  });

  it("counts the nights newest first and rolls them up", async (ctx) => {
    if (!reachable) return ctx.skip();
    const probe = (await report()).probes[0];
    expect(probe?.nights.map((n) => n.probe.number)).toEqual([9, 7, 5, 3, 1]);
    expect(probe?.nights.map((n) => n.verdict)).toEqual([
      "clean",
      "clean",
      "probe_failed",
      "differs",
      "no_baseline",
    ]);
    expect(probe?.totals).toEqual({
      nights: 5,
      clean: 2,
      differing: 1,
      failed: 1,
      noBaseline: 1,
    });
    expect(probe?.rollup).toBe(
      "2 of 5 nights clean · 1 night differs · 1 night failed · 1 night without a baseline",
    );
  });

  it("calls a night with the same outcomes clean", async (ctx) => {
    if (!reachable) return ctx.skip();
    const night = (await report()).probes[0]?.nights[1];
    expect(night?.probe).toEqual({
      id: "run_7",
      number: 7,
      version: "1.12.2",
      status: "succeeded",
      durationMs: 60_007,
      startedAt: expect.any(String),
    });
    expect(night?.baseline?.id).toBe("run_6");
    expect(night?.baseline?.version).toBe("1.11.15");
    expect(night?.modelsFailedOnlyOnProbe).toEqual([]);
    expect(night?.modelsFailedOnlyOnBaseline).toEqual([]);
    expect(night?.testsChanged).toEqual([]);
    expect(night?.deprecations).toEqual([]);
    expect(night?.summary).toBe("Clean: 2 models, 2 tests, no new deprecations.");
  });

  it("counts each node once, and still counts them when nothing failed and nothing is tested", async (ctx) => {
    if (!reachable) return ctx.skip();
    const night = (await report()).probes[0]?.nights[0];
    expect(night?.probe.number).toBe(9);
    expect(night?.modelsFailedOnlyOnProbe).toEqual([]);
    expect(night?.summary).toBe("Clean: 2 models, 0 tests, no new deprecations.");
  });

  it("names the model, the test and the one new deprecation on a night that differs", async (ctx) => {
    if (!reachable) return ctx.skip();
    const night = (await report()).probes[0]?.nights[3];
    expect(night?.probe.number).toBe(3);
    expect(night?.baseline?.number).toBe(2);
    expect(night?.modelsFailedOnlyOnProbe).toEqual(["customers"]);
    expect(night?.modelsFailedOnlyOnBaseline).toEqual([]);
    expect(night?.testsChanged).toEqual([
      { name: "unique_orders_id", baseline: "pass", probe: "fail" },
    ]);
    // The macro warning the baseline emitted too is the same group and does not count.
    expect(night?.deprecations).toEqual([{ message: NEW_DEPRECATION, count: 1 }]);
    expect(night?.summary).toBe(
      "1 model failed only on the probe, 1 test changed outcome and 1 new deprecation warning.",
    );
  });

  it("says so when the probe itself failed", async (ctx) => {
    if (!reachable) return ctx.skip();
    const night = (await report()).probes[0]?.nights[2];
    expect(night?.probe.number).toBe(5);
    expect(night?.probe.status).toBe("failed");
    expect(night?.verdict).toBe("probe_failed");
    expect(night?.modelsFailedOnlyOnProbe).toEqual(["orders"]);
    expect(night?.summary).toBe("Probe failed at dbt build.");
  });

  it("compares nothing when no production run came before the probe", async (ctx) => {
    if (!reachable) return ctx.skip();
    const night = (await report()).probes[0]?.nights[4];
    expect(night?.probe.number).toBe(1);
    expect(night?.baseline).toBeNull();
    expect(night?.modelsFailedOnlyOnProbe).toEqual([]);
    expect(night?.testsChanged).toEqual([]);
    expect(night?.deprecations).toEqual([]);
    expect(night?.summary).toBe("No production run to compare against.");
  });

  it("returns no probes for a project that pins one line and never leaves it", async (ctx) => {
    if (!reachable) return ctx.skip();
    const r = await report(
      `/api/workspaces/${SLUG}/projects/${PLAIN_PROJECT}/upgrade-report?days=30`,
    );
    expect(r.probes).toEqual([]);
    expect(r.project.slug).toBe(PLAIN_PROJECT);
  });
});
