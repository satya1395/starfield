import { randomUUID } from "node:crypto";
import { TRIAL_LIMITS } from "@starfield/contracts";
import { describe, expect, it } from "vitest";
import type { schema } from "../db";
import { limitsOf, overridesOf, planKindOf, planOf, trialEnd } from "./plan";

/**
 * One knob at a time. Every limit check in this file goes through `planOf`,
 * `planKindOf`, `limitsOf` or `trialEnd`, so these four are where an override either lands or
 * does not — `assertCanRun`, `assertCanCreateProject` and `assertCanAddEnvironment` only ask them
 * questions. The end-to-end proof that the assertions then behave (a raised project limit lets a
 * project through, a pause refuses a run) is in routes/staff.test.ts, which needs fixtures.
 *
 * The rows here are built by hand rather than inserted: nothing under test writes, and `planOf`'s
 * counting query against an id no row carries answers zero for every used-figure, which is
 * exactly the blank slate these cases want.
 */
type WorkspaceRow = typeof schema.workspaces.$inferSelect;

const DAY_MS = 86_400_000;
const CREATED = new Date("2026-01-01T00:00:00.000Z");

function workspace(over: Partial<WorkspaceRow> = {}): WorkspaceRow {
  return {
    id: randomUUID(),
    slug: "knobs",
    name: "Knobs",
    region: "us-east-1",
    defaultDbtVersion: "1.12",
    timezone: "UTC",
    joinPolicy: "invite",
    joinDomain: null,
    workosOrganizationId: null,
    plan: "trial",
    trialEndsAt: new Date(CREATED.getTime() + 30 * DAY_MS),
    overrides: null,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  } as WorkspaceRow;
}

describe("overridesOf", () => {
  it("reads an empty object out of a null column", () => {
    expect(overridesOf(workspace())).toEqual({});
  });

  it("treats a malformed column as no overrides at all", () => {
    // A hand-written SQL update with a typo must never be the thing that opens a limit.
    expect(overridesOf(workspace({ overrides: { projects: "lots" } }))).toEqual({});
    expect(overridesOf(workspace({ overrides: { projects: -1 } }))).toEqual({});
    expect(limitsOf(workspace({ overrides: { projects: "lots" } })).projects).toBe(
      TRIAL_LIMITS.projects,
    );
  });
});

describe("the plan knob", () => {
  it("follows the column when there is no override", () => {
    expect(planKindOf(workspace({ plan: "trial" }))).toBe("trial");
    expect(planKindOf(workspace({ plan: "team" }))).toBe("paid");
  });

  it("lets support put a team workspace back on a trial, and a trial on a paid plan", () => {
    expect(planKindOf(workspace({ plan: "team", overrides: { plan: "trial" } }))).toBe("trial");
    expect(planKindOf(workspace({ plan: "trial", overrides: { plan: "paid" } }))).toBe("paid");
    expect(planKindOf(workspace({ plan: "trial", overrides: { plan: "internal" } }))).toBe(
      "internal",
    );
  });
});

describe("the limit knobs", () => {
  it("falls back to TRIAL_LIMITS for every limit with no override", () => {
    expect(limitsOf(workspace())).toEqual({
      projects: TRIAL_LIMITS.projects,
      repositories: TRIAL_LIMITS.repositories,
      environments: TRIAL_LIMITS.environments,
      computeMinutes: TRIAL_LIMITS.computeMinutes,
    });
  });

  it("takes each limit from the override, one at a time", () => {
    for (const key of ["projects", "repositories", "environments", "computeMinutes"] as const) {
      const limits = limitsOf(workspace({ overrides: { [key]: 42 } }));
      expect(limits[key], key).toBe(42);
      // The other three are untouched: a knob is a knob, not a profile.
      for (const other of ["projects", "repositories", "environments", "computeMinutes"] as const) {
        if (other !== key)
          expect(limits[other], `${key} left ${other} alone`).toBe(TRIAL_LIMITS[other]);
      }
    }
  });

  it("accepts zero, which is a real answer and not 'unset'", () => {
    expect(limitsOf(workspace({ overrides: { projects: 0 } })).projects).toBe(0);
  });
});

describe("the trialEndsAt knob", () => {
  it("uses the column, then the created-at fallback, when there is no override", () => {
    const ends = new Date("2026-03-01T00:00:00.000Z");
    expect(trialEnd(workspace({ trialEndsAt: ends })).toISOString()).toBe(ends.toISOString());
    expect(trialEnd(workspace({ trialEndsAt: null })).toISOString()).toBe(
      new Date(CREATED.getTime() + TRIAL_LIMITS.days * DAY_MS).toISOString(),
    );
  });

  it("prefers the override over both", () => {
    const ws = workspace({ overrides: { trialEndsAt: "2027-06-01T00:00:00.000Z" } });
    expect(trialEnd(ws).toISOString()).toBe("2027-06-01T00:00:00.000Z");
  });
});

describe("planOf", () => {
  it("reports the overridden limits, and no limits at all on an overridden plan", async (ctx) => {
    if (!process.env.TEST_DATABASE_URL) return ctx.skip();
    const raised = await planOf(
      workspace({ overrides: { projects: 25, computeMinutes: 5000 } }),
      new Date("2026-01-10T00:00:00.000Z"),
    );
    expect(raised.plan).toBe("trial");
    expect(raised.projects).toEqual({ used: 0, limit: 25 });
    expect(raised.computeMinutes).toEqual({ used: 0, limit: 5000 });
    expect(raised.repositories.limit).toBe(TRIAL_LIMITS.repositories);

    const paid = await planOf(workspace({ overrides: { plan: "paid" } }));
    expect(paid.plan).toBe("team");
    expect(paid.trial).toBeNull();
    for (const key of ["projects", "repositories", "environments", "computeMinutes"] as const) {
      expect(paid[key].limit, key).toBeNull();
    }
  });

  it("takes the trial clock from the override", async (ctx) => {
    if (!process.env.TEST_DATABASE_URL) return ctx.skip();
    const now = new Date("2026-02-01T00:00:00.000Z");
    // The column says the trial ended on 2026-01-31; the override says it has not.
    const ws = workspace({ overrides: { trialEndsAt: "2026-02-11T00:00:00.000Z" } });
    const plan = await planOf(ws, now);
    expect(plan.trial?.expired).toBe(false);
    expect(plan.trial?.daysLeft).toBe(10);
    expect((await planOf(workspace(), now)).trial?.expired).toBe(true);
  });
});
