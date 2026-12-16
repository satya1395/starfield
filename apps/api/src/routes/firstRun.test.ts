import { GetStarted, SampleProjectCreated, Team, WorkspacePlan } from "@starfield/contracts";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "../app";
import { getSystemDb, schema } from "../db";

/**
 * The guided first run against TEST_DATABASE_URL: a new workspace starts a trial with a default
 * team, Get started reports what is still missing, and the sample project is created (with its
 * compute acknowledged), runs once and keeps its temporary database out of Connections. Rows are
 * namespaced `firstrun+` / `fr-` and removed in afterAll. Responses are parsed with the
 * contracts, so a drift between this file and the API is a failure here.
 */
const app = createApp();

function session() {
  const jar: string[] = [];
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await app.request(path, {
      ...init,
      headers: {
        cookie: jar.join("; "),
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    const set = res.headers.get("set-cookie");
    if (set) jar.push(set.split(";")[0] as string);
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

const OWNER = "firstrun+owner@acme.com";
const SLUG = "fr-first-run";
const ApiError = z.object({ message: z.string() });
let reachable = false;
let workspaceId = "";
const s = session();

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
  // The dev login signs in an existing user; this file makes its own rather than leaning on the seed.
  await db
    .insert(schema.users)
    .values({ email: OWNER, name: "First Run Owner" })
    .onConflictDoNothing();
  await s.signIn(OWNER);
  const created = await s.call("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({ name: "First Run", slug: SLUG, timezone: "UTC", joinPolicy: "invite" }),
  });
  if (created.status !== 201) throw new Error(`workspace create failed: ${created.status}`);
  const [ws] = await db
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, SLUG))
    .limit(1);
  workspaceId = ws?.id ?? "";
});

afterAll(async () => {
  if (!reachable) return;
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, SLUG));
  await db.delete(schema.users).where(inArray(schema.users.email, [OWNER]));
});

const planNow = async () =>
  WorkspacePlan.parse(await (await s.call(`/api/workspaces/${SLUG}/plan`)).json());
const getStartedNow = async () =>
  GetStarted.parse(await (await s.call(`/api/workspaces/${SLUG}/get-started`)).json());

describe("guided first run", () => {
  it("starts a new workspace on a trial with a default team", async (ctx) => {
    if (!reachable) return ctx.skip();
    const plan = await planNow();
    expect(plan.plan).toBe("trial");
    expect(plan.trial?.expired).toBe(false);
    expect(plan.trial?.daysLeft).toBeGreaterThan(28);
    expect(plan.computeMinutes).toEqual({ used: 0, limit: 100 });
    expect(plan.projects).toEqual({ used: 0, limit: 3 });
    const teams = z.array(Team).parse(await (await s.call(`/api/workspaces/${SLUG}/teams`)).json());
    expect(teams.map((t) => t.id)).toEqual(["data-team"]);
  });

  it("reports nothing done before anything is connected", async (ctx) => {
    if (!reachable) return ctx.skip();
    const g = await getStartedNow();
    expect(g.done).toBe(0);
    expect(g.github.installed).toBe(false);
    expect(g.warehouse).toEqual({ connections: 0, passing: null });
    expect(g.project).toBeNull();
    expect(g.sample).toBeNull();
    expect(g.defaultTeam).toEqual({ id: "data-team", name: "Data team" });
  });

  it("refuses the sample project until its compute is acknowledged", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/workspaces/${SLUG}/sample-project`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).message).toMatch(/Confirm compute usage/);
  });

  it("creates the sample project, queues its run, and hides its database", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/workspaces/${SLUG}/sample-project`, {
      method: "POST",
      body: JSON.stringify({ acknowledgeCompute: true }),
    });
    expect(res.status).toBe(201);
    const created = SampleProjectCreated.parse(await res.json());
    expect(created.slug).toBe("sample-analytics");

    const g = await getStartedNow();
    expect(g.sample?.slug).toBe("sample-analytics");
    expect(g.sample?.run?.number).toBe(created.runNumber);
    expect(g.sample?.run?.status).toBe("queued");
    // The sample is not a project of the plan, so step 3 is still open.
    expect(g.project).toBeNull();
    expect(g.done).toBe(0);

    // Its per-run database is part of the sample, never a connection to manage.
    const connections = await (await s.call(`/api/workspaces/${SLUG}/connections`)).json();
    expect(connections).toEqual([]);
    expect((await planNow()).projects.used).toBe(0);

    // The queued run is planned with the sample's own first step.
    const [run] = await getSystemDb()
      .select({ id: schema.runs.id })
      .from(schema.runs)
      .where(eq(schema.runs.workspaceId, workspaceId))
      .limit(1);
    expect(run).toBeDefined();
    const steps = await getSystemDb()
      .select({ name: schema.runSteps.name })
      .from(schema.runSteps)
      .where(eq(schema.runSteps.runId, run?.id ?? ""));
    expect(steps.map((x) => x.name)).toContain("Copy sample project");
  });

  it("refuses a second sample project", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/workspaces/${SLUG}/sample-project`, {
      method: "POST",
      body: JSON.stringify({ acknowledgeCompute: true }),
    });
    expect(res.status).toBe(409);
  });

  it("stops new runs once the trial's compute minutes are spent", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    await db
      .insert(schema.usageRecords)
      .values({ workspaceId, projectSlug: "sample-analytics", minutes: 100 });
    expect((await planNow()).computeMinutes.used).toBe(100);
    const res = await s.call(
      `/api/workspaces/${SLUG}/projects/sample-analytics/jobs/job_sample_build/actions`,
      { method: "POST", body: JSON.stringify({ action: "run" }) },
    );
    expect(res.status).toBe(402);
    expect(ApiError.parse(await res.json()).message).toMatch(/compute minutes are used up/);
    await db.delete(schema.usageRecords).where(eq(schema.usageRecords.workspaceId, workspaceId));
  });

  it("keeps the trial to three projects of its own", async (ctx) => {
    if (!reachable) return ctx.skip();
    // Three projects use the allowance; the sample never counts.
    await getSystemDb()
      .insert(schema.projects)
      .values(
        ["fr-real", "fr-real-2", "fr-real-3"].map((slug) => ({
          workspaceId,
          slug,
          name: slug,
          repoFullName: `acme/${slug}`,
          ownerTeam: "data-team",
        })),
      );
    const res = await s.call(`/api/workspaces/${SLUG}/projects`, {
      method: "POST",
      body: JSON.stringify({
        name: "fr-second",
        repo: "acme/fr-second",
        branch: "main",
        subdirectory: "/",
        ownerTeamId: "data-team",
        environments: [],
        job: null,
        runNow: false,
        docs: false,
      }),
    });
    expect(res.status).toBe(402);
    expect(ApiError.parse(await res.json()).message).toMatch(/3 projects/);
  });
});
