import { describe, expect, it } from "vitest";
import { launchDecision, launchForQueued } from "./index";

/**
 * The queued sweep used to start one Fargate task every 30 s for a run no runner could
 * claim, forever. The rule is now bounded — grace window, attempt cap, then the run is failed —
 * and this checks both the rule itself and one sweep over real queued rows.
 */
const now = new Date("2026-09-14T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

describe("queued launch rule", () => {
  it("waits out the grace window, relaunches to the cap, then gives up", () => {
    expect(launchDecision({ launchAttempts: 0, lastLaunchedAt: null }, now)).toBe("launch");
    // A task launched a minute ago still has time to claim it.
    expect(launchDecision({ launchAttempts: 1, lastLaunchedAt: ago(60_000) }, now)).toBe("wait");
    expect(launchDecision({ launchAttempts: 1, lastLaunchedAt: ago(4 * 60_000) }, now)).toBe(
      "launch",
    );
    expect(launchDecision({ launchAttempts: 2, lastLaunchedAt: ago(4 * 60_000) }, now)).toBe(
      "launch",
    );
    // Three tasks came and went: nothing is going to claim this run.
    expect(launchDecision({ launchAttempts: 3, lastLaunchedAt: ago(4 * 60_000) }, now)).toBe(
      "give-up",
    );
    // Even at the cap, the last task keeps the run to itself until its window closes.
    expect(launchDecision({ launchAttempts: 3, lastLaunchedAt: ago(30_000) }, now)).toBe("wait");
  });
});

async function dbReachable() {
  try {
    const { getDb } = await import("../db");
    await getDb().execute("select 1");
    return true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return false;
  }
}

/** Three queued runs on the seeded project, one per decision the sweep can make. */
async function seedQueuedRuns(createdAt: Date) {
  const { eq } = await import("drizzle-orm");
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
    .where(eq(schema.projects.workspaceId, ws.id))
    .limit(1);
  if (!project) throw new Error("seed project is missing");
  const [environment] = await db
    .select()
    .from(schema.environments)
    .where(eq(schema.environments.projectId, project.id))
    .limit(1);
  if (!environment) throw new Error("seed environment is missing");
  const row = (number: number, launchAttempts: number, lastLaunchedAt: Date | null) => ({
    workspaceId: ws.id,
    projectId: project.id,
    number,
    jobName: "launch sweep",
    environmentId: environment.id,
    status: "queued" as const,
    trigger: "Test",
    commands: ["dbt build"],
    createdAt,
    launchAttempts,
    lastLaunchedAt,
  });
  return await db
    .insert(schema.runs)
    .values([
      row(940_001, 0, null),
      row(940_002, 1, ago(60_000)),
      row(940_003, 3, ago(10 * 60_000)),
    ])
    .returning();
}

describe("queued sweep in ECS launch mode", () => {
  it("launches once per eligible run, holds the fresh one, fails the hopeless one", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const { inArray } = await import("drizzle-orm");
    const { getSystemDb, schema } = await import("../db");
    const db = getSystemDb();
    const seeded = await seedQueuedRuns(ago(10 * 60_000));
    const ids = seeded.map((r) => r.id);
    try {
      const asked: number[] = [];
      // The stub stands in for RunTask and starts everything it is asked for.
      const launch = async (_reason: string, wanted = 1) => {
        asked.push(wanted);
        return wanted;
      };
      await launchForQueued(now, launch, "ecs");
      const after = await db.select().from(schema.runs).where(inArray(schema.runs.id, ids));
      const byNumber = new Map(after.map((r) => [r.number, r]));
      const fresh = byNumber.get(940_001);
      const waiting = byNumber.get(940_002);
      const hopeless = byNumber.get(940_003);

      // One RunTask call for the sweep, and it covered our launchable run.
      expect(asked).toHaveLength(1);
      expect(asked[0]).toBeGreaterThanOrEqual(1);
      expect(fresh?.launchAttempts).toBe(1);
      expect(fresh?.lastLaunchedAt?.toISOString()).toBe(now.toISOString());
      expect(fresh?.status).toBe("queued");

      // Inside its grace window: untouched, and no extra task bought for it.
      expect(waiting?.launchAttempts).toBe(1);
      expect(waiting?.lastLaunchedAt?.toISOString()).toBe(ago(60_000).toISOString());
      expect(waiting?.status).toBe("queued");

      // Past the cap: failed with a sentence that names the cap and the likely reason.
      expect(hopeless?.status).toBe("failed");
      expect(hopeless?.result).toMatch(/^No runner could start this run after 3 attempts: /);
      expect(hopeless?.result).toMatch(/adapter/);
      expect(hopeless?.launchAttempts).toBe(3);

      // A second sweep in the same minute buys nothing: every run is now waiting or closed.
      await launchForQueued(now, launch, "ecs");
      expect(asked).toHaveLength(1);

      // Poll mode (a long-lived runner) is untouched by all of this.
      await launchForQueued(new Date(now.getTime() + 60 * 60_000), launch, "poll");
      expect(asked).toHaveLength(1);
    } finally {
      await db.delete(schema.runSteps).where(inArray(schema.runSteps.runId, ids));
      await db.delete(schema.runs).where(inArray(schema.runs.id, ids));
    }
  });
});
