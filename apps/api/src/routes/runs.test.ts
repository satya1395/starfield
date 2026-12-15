import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Two things a run's actions must do, neither of which they used to.
 *
 * 1. A re-run creates a *new queued run* through `createRun`, the same path the scheduler and
 *    Run now use, so a runner actually claims it and the minutes are billed. The old code only
 *    flipped the original row back to `running`: with a real runner that run was failed by the
 *    next lost-run sweep or sat `running` forever, and `usage_records` (unique on `run_id`)
 *    never got a second row.
 * 2. Every path that closes a run goes through `finalizeRun`, so the lost-run sweep and a cancel
 *    do the same finishing work the runner's `finish` does — usage, last builds, the GitHub
 *    check and alert evaluation — instead of each doing a different subset.
 *
 * Needs TEST_DATABASE_URL (see apps/api/CLAUDE.md); skips without a reachable database.
 */

// The one seam that shows an evaluation was scheduled. It calls through, so the evaluation
// really runs and `drainAlertEvaluations` in test-setup.ts still waits for it.
const scheduled: string[] = [];
vi.mock("../alerts/evaluate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../alerts/evaluate")>();
  return {
    ...actual,
    scheduleAlertEvaluation: (runId: string) => {
      scheduled.push(runId);
      actual.scheduleAlertEvaluation(runId);
    },
  };
});

import { and, eq, inArray } from "drizzle-orm";
import { createApp } from "../app";
import { getSystemDb, schema } from "../db";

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

async function dbReachable() {
  try {
    await getSystemDb().execute("select 1");
    return true;
  } catch (e) {
    // A configured test database must work; only an unconfigured one may skip.
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

type Fixture = {
  workspaceId: string;
  projectId: string;
  job: typeof schema.jobs.$inferSelect;
};
let fx: Fixture | null = null;
/** Every run this file creates, seeded or created by an action, so afterAll can remove them. */
const created = new Set<string>();

/**
 * Run numbers above everything the project already has, in steps wide enough that the re-runs
 * `createRun` numbers itself (max + 1) never land on the next fixture.
 */
let nextNumber = 951_000;
function takeNumber() {
  nextNumber += 100;
  return nextNumber;
}

async function seedRun(over: Partial<typeof schema.runs.$inferInsert> = {}) {
  if (!fx) throw new Error("fixture missing");
  const db = getSystemDb();
  const [run] = await db
    .insert(schema.runs)
    .values({
      workspaceId: fx.workspaceId,
      projectId: fx.projectId,
      number: takeNumber(),
      jobId: fx.job.id,
      jobName: fx.job.name,
      environmentId: fx.job.environmentId,
      status: "failed",
      kind: "manual",
      trigger: "Manual · re-run fixture",
      commands: fx.job.commands,
      result: "1 model failed",
      retries: 0,
      ...over,
    })
    .returning();
  if (!run) throw new Error("could not seed a run");
  created.add(run.id);
  await db.insert(schema.runSteps).values(
    [
      { index: 1, name: "Clone repository", command: null, state: "pass" as const },
      { index: 2, name: "dbt deps", command: "dbt deps", state: "pass" as const },
      { index: 3, name: "dbt seed", command: "dbt seed", state: "pass" as const },
      ...fx.job.commands.map((cmd, i) => ({
        index: 4 + i,
        name: cmd.split(/\s+/).slice(0, 2).join(" "),
        command: cmd,
        state: "fail" as const,
      })),
    ].map((s) => ({ ...s, workspaceId: run.workspaceId, runId: run.id, sub: "" })),
  );
  return run;
}

const readRun = async (id: string) => {
  const [row] = await getSystemDb()
    .select()
    .from(schema.runs)
    .where(eq(schema.runs.id, id))
    .limit(1);
  return row ?? null;
};

const usageFor = async (id: string) =>
  getSystemDb().select().from(schema.usageRecords).where(eq(schema.usageRecords.runId, id));

const action = (number: number, body: Record<string, string>) =>
  user(`/api/workspaces/acme-data/projects/acme-analytics/runs/run_${number}/actions`, {
    method: "POST",
    body: JSON.stringify(body),
  });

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
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, ws.id), eq(schema.projects.slug, "acme-analytics")))
    .limit(1);
  if (!project) throw new Error("seed project acme-analytics is missing");
  const [job] = await db
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.projectId, project.id), eq(schema.jobs.slug, "job_weekly")))
    .limit(1);
  if (!job) throw new Error("seed job job_weekly is missing");
  fx = { workspaceId: ws.id, projectId: project.id, job };
  const login = await user("/api/auth/dev-login", {
    method: "POST",
    body: JSON.stringify({ email: "uma@acme.com" }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  if (cookie && !cookies.includes(cookie)) cookies.push(cookie);
});

afterAll(async () => {
  if (!created.size) return;
  const db = getSystemDb();
  const ids = [...created];
  await db.delete(schema.usageRecords).where(inArray(schema.usageRecords.runId, ids));
  await db.delete(schema.runResults).where(inArray(schema.runResults.runId, ids));
  await db.delete(schema.runSteps).where(inArray(schema.runSteps.runId, ids));
  // Re-runs point at their original, so clear the link before deleting in one go.
  await db.update(schema.runs).set({ rerunOfRunId: null }).where(inArray(schema.runs.id, ids));
  await db.delete(schema.runs).where(inArray(schema.runs.id, ids));
});

describe("re-run actions", () => {
  it("queues a new run linked to the original and leaves the original alone", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const original = await seedRun({ gitSha: "abc1234", gitMessage: "fix orders" });
    const before = await readRun(original.id);

    const res = await action(original.number, { action: "rerun_all" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; runId: string | null };
    expect(body.ok).toBe(true);
    expect(body.runId).toBeTruthy();
    expect(body.runId).not.toBe(`run_${original.number}`);

    const [fresh] = await getSystemDb()
      .select()
      .from(schema.runs)
      .where(
        and(
          eq(schema.runs.projectId, original.projectId),
          eq(schema.runs.number, Number((body.runId as string).replace("run_", ""))),
        ),
      )
      .limit(1);
    if (!fresh) throw new Error("the re-run was not created");
    created.add(fresh.id);

    // A real queued run: a runner can claim this one, and it is billed when it finishes.
    expect(fresh.status).toBe("queued");
    expect(fresh.rerunOfRunId).toBe(original.id);
    expect(fresh.jobId).toBe(original.jobId);
    expect(fresh.environmentId).toBe(original.environmentId);
    expect(fresh.commands).toEqual(original.commands);
    expect(fresh.gitSha).toBe("abc1234");
    expect(fresh.kind).toBe("manual");
    expect(fresh.trigger).toMatch(new RegExp(`^Re-run of #${original.number} · `));
    expect(fresh.retries).toBe(original.retries + 1);
    // It has its own step plan to report against.
    const steps = await getSystemDb()
      .select()
      .from(schema.runSteps)
      .where(eq(schema.runSteps.runId, fresh.id));
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((s) => s.state === "pending")).toBe(true);

    // The original is immutable: same status, same result, same steps, no new trigger line.
    const after = await readRun(original.id);
    expect(after?.status).toBe(before?.status);
    expect(after?.result).toBe(before?.result);
    expect(after?.trigger).toBe(before?.trigger);
    expect(after?.retries).toBe(before?.retries);
    expect(after?.finishedAt?.toISOString()).toBe(before?.finishedAt?.toISOString());
  });

  it("re-runs from the failed command onward, keeping the earlier ones out", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const original = await seedRun();
    // Step 4 is the first job command and step 5 the second; mark only the second failed.
    const db = getSystemDb();
    const steps = await db
      .select()
      .from(schema.runSteps)
      .where(eq(schema.runSteps.runId, original.id));
    const first = steps.find((s) => s.index === 4);
    if (first)
      await db
        .update(schema.runSteps)
        .set({ state: "pass" })
        .where(eq(schema.runSteps.id, first.id));

    const res = await action(original.number, { action: "rerun_from_failure" });
    const { runId } = (await res.json()) as { runId: string };
    const [fresh] = await db
      .select()
      .from(schema.runs)
      .where(
        and(
          eq(schema.runs.projectId, original.projectId),
          eq(schema.runs.number, Number(runId.replace("run_", ""))),
        ),
      )
      .limit(1);
    if (!fresh) throw new Error("the re-run was not created");
    created.add(fresh.id);
    expect(fresh.commands).toEqual([original.commands[1]]);
    // Fewer commands than the job has: the run is marked as overridden, like any partial run.
    expect(fresh.overridden).toBe(true);
  });
});

describe("one finish path for every way a run ends", () => {
  it("the lost-run sweep bills the minutes and evaluates alerts", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const now = new Date("2026-09-15T12:00:00Z");
    const lost = await seedRun({
      status: "running",
      claimedAt: new Date(now.getTime() - 20 * 60_000),
      heartbeatAt: new Date(now.getTime() - 10 * 60_000),
      startedAt: new Date(now.getTime() - 20 * 60_000),
      result: "running",
    });
    scheduled.length = 0;
    // The sweep on its own, not the whole tick: enqueuing due jobs would create runs of its own.
    const { sweepLostRuns } = await import("../scheduler/index");
    await sweepLostRuns(now);

    const after = await readRun(lost.id);
    expect(after?.status).toBe("failed");
    expect(after?.result).toBe("Runner lost contact");
    // 20 minutes of Fargate went somewhere; `finish` would have billed them and so does this.
    const usage = await usageFor(lost.id);
    expect(usage).toHaveLength(1);
    expect(usage[0]?.minutes).toBe(20);
    // And the alerts that should fire for a failed run now fire for a lost one too.
    expect(scheduled).toContain(lost.id);
  });

  it("cancelling a run no runner holds closes it through the same path", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    // `running` with no `claimed_at` is the state the old re-run left behind, and the state a
    // queued run is in when its task never arrives; the route closes it itself either way.
    const started = new Date(Date.now() - 3 * 60_000);
    const run = await seedRun({ status: "running", startedAt: started, result: "running" });
    // Mid-flight: one step running, one still queued behind it.
    const db = getSystemDb();
    await db
      .update(schema.runSteps)
      .set({ state: "run" })
      .where(and(eq(schema.runSteps.runId, run.id), eq(schema.runSteps.index, 4)));
    await db
      .update(schema.runSteps)
      .set({ state: "pending" })
      .where(and(eq(schema.runSteps.runId, run.id), eq(schema.runSteps.index, 5)));
    scheduled.length = 0;

    const res = await action(run.number, { action: "cancel" });
    expect(res.status).toBe(200);
    expect((await res.json()) as { runId: string | null }).toEqual({ ok: true, runId: null });

    const after = await readRun(run.id);
    expect(after?.status).toBe("cancelled");
    expect(after?.finishedAt).toBeTruthy();
    // Usage and alert evaluation, neither of which this path used to do.
    const usage = await usageFor(run.id);
    expect(usage).toHaveLength(1);
    expect(usage[0]?.minutes).toBeGreaterThanOrEqual(3);
    expect(scheduled).toContain(run.id);

    const steps = await db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, run.id));
    expect(steps.find((s) => s.index === 4)?.state).toBe("cancel");
    expect(steps.find((s) => s.index === 5)?.state).toBe("skip");
  });

  it("does not bill a queued run nobody ever started", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const run = await seedRun({ status: "queued", result: "Queued · waiting for a runner" });
    scheduled.length = 0;
    expect((await action(run.number, { action: "cancel" })).status).toBe(200);
    expect((await readRun(run.id))?.status).toBe("cancelled");
    // No `started_at`, so no compute: the finalize path bills nothing but still alerts.
    expect(await usageFor(run.id)).toHaveLength(0);
    expect(scheduled).toContain(run.id);
  });
});

describe("the Sources tab", () => {
  it("shows the freshness the runner sent instead of an em dash", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const run = await seedRun({ status: "succeeded", result: "1 source checked" });
    const db = getSystemDb();
    await db.insert(schema.runResults).values([
      {
        workspaceId: run.workspaceId,
        runId: run.id,
        step: 4,
        uniqueId: "source.acme.stripe.payments",
        type: "source",
        name: "stripe.payments",
        status: "warn",
        executionMs: 500,
        // `rows` is null for a source — that is exactly what used to make the tab say "—".
        rows: null,
        freshnessMinutes: 125,
        maxLoadedAt: new Date("2026-09-15T06:00:00Z"),
        message: "Loaded at 2026-09-15T06:00:00Z",
      },
      {
        workspaceId: run.workspaceId,
        runId: run.id,
        step: 4,
        uniqueId: "source.acme.stripe.refunds",
        type: "source",
        name: "stripe.refunds",
        status: "error",
        executionMs: 100,
        rows: null,
        message: "could not read the table",
      },
    ]);
    const res = await user(
      `/api/workspaces/acme-data/projects/acme-analytics/runs/run_${run.number}/sources`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rows: { name: string; state: string; lastLoaded: string }[];
    };
    const warned = body.rows.find((r) => r.name === "stripe.payments");
    const errored = body.rows.find((r) => r.name === "stripe.refunds");
    expect(warned?.state).toBe("stale");
    expect(warned?.lastLoaded).toBe("2h 5m ago");
    // Nothing to age from, so the row says what happened and when it was checked — not "—".
    expect(errored?.state).toBe("error");
    expect(errored?.lastLoaded).toMatch(/^error · checked /);
  });
});
