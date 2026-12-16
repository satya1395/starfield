import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSystemDb, schema } from "../db";
import { enqueueJob } from "./index";

/**
 * `lastScheduledAt` records a fire that tried to start a run; the run heartbeat
 * (scripts/ops/run-heartbeat.sql) expects a successful scheduled run for every job fired in the
 * last 26 hours. A fire skipped because the project was paused must therefore leave it alone, or
 * resuming the project would raise a false outage for a run that was never meant to start. Both
 * fires still advance `nextRunAt`, which is what stops the next tick firing the job again.
 */
const SLUG = "fire-test";
const now = new Date("2026-09-15T12:00:30Z");
const due = new Date("2026-09-15T12:00:00Z");
let reachable = false;

async function jobIn(paused: boolean) {
  const db = getSystemDb();
  const [ws] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.slug, SLUG));
  const slug = paused ? "paused" : "running";
  const [project] = await db
    .insert(schema.projects)
    .values({
      workspaceId: ws?.id as string,
      slug,
      name: slug,
      repoFullName: `acme/${slug}`,
      ownerTeam: "Data",
      paused,
    })
    .returning();
  const [conn] = await db
    .insert(schema.connections)
    .values({
      workspaceId: ws?.id as string,
      slug: `${slug}-wh`,
      name: "Warehouse",
      type: "Postgres",
      account: "acme",
      authMethod: "password",
    })
    .returning();
  const [env] = await db
    .insert(schema.environments)
    .values({
      workspaceId: ws?.id as string,
      projectId: project?.id as string,
      connectionId: conn?.id as string,
      slug: "prod",
      name: "Production",
      kind: "production",
      schema: "analytics",
    })
    .returning();
  const [job] = await db
    .insert(schema.jobs)
    .values({
      workspaceId: ws?.id as string,
      projectId: project?.id as string,
      environmentId: env?.id as string,
      slug: "nightly",
      name: "Nightly",
      commands: ["dbt build"],
      trigger: "cron",
      cron: "0 12 * * 0-6",
      nextRunAt: due,
    })
    .returning();
  return {
    job: job as typeof schema.jobs.$inferSelect,
    project: project as typeof schema.projects.$inferSelect,
  };
}

const reread = async (id: string) =>
  (await getSystemDb().select().from(schema.jobs).where(eq(schema.jobs.id, id)))[0];

beforeAll(async () => {
  try {
    await getSystemDb().execute("select 1");
    reachable = true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return;
  }
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, SLUG));
  await db.insert(schema.workspaces).values({ slug: SLUG, name: SLUG, plan: "team" });
});

afterAll(async () => {
  if (reachable)
    await getSystemDb().delete(schema.workspaces).where(eq(schema.workspaces.slug, SLUG));
});

describe("a scheduler fire", () => {
  it("in a running project records the fire and starts a scheduled run", async (ctx) => {
    if (!reachable) return ctx.skip();
    const { job, project } = await jobIn(false);
    await enqueueJob(job, project, now);
    const after = await reread(job.id);
    expect(after?.lastScheduledAt?.toISOString()).toBe(now.toISOString());
    expect(after?.nextRunAt?.toISOString()).toBe("2026-09-16T12:00:00.000Z");
    const runs = await getSystemDb()
      .select()
      .from(schema.runs)
      .where(and(eq(schema.runs.jobId, job.id), eq(schema.runs.kind, "scheduled")));
    expect(runs).toHaveLength(1);
  });

  it("in a paused project advances the schedule but records no fire", async (ctx) => {
    if (!reachable) return ctx.skip();
    const { job, project } = await jobIn(true);
    await enqueueJob(job, project, now);
    const after = await reread(job.id);
    expect(after?.lastScheduledAt).toBeNull();
    expect(after?.nextRunAt?.toISOString()).toBe("2026-09-16T12:00:00.000Z");
    const runs = await getSystemDb()
      .select()
      .from(schema.runs)
      .where(eq(schema.runs.jobId, job.id));
    expect(runs).toHaveLength(0);
  });
});
