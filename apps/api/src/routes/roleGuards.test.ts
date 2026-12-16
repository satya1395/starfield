import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../app";

/**
 * Two boundaries the guards have to hold, against the seeded acme workspace:
 * a project viewer may read a project but may not change a job or a run, and a workspace admin
 * may manage members without being able to mint or unmake an owner.
 */
const app = createApp();
const base = "/api/workspaces/acme-data/projects/acme-analytics";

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

/** Signs in as a seeded email and returns the cookie header for that user. */
async function signIn(email: string) {
  const res = await app.request("/api/auth/dev-login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error(`dev login failed for ${email}: ${res.status}`);
  return cookie;
}

const get = (path: string, cookie: string) => app.request(path, { headers: { cookie } });
const post = (path: string, cookie: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const put = (path: string, cookie: string, body: unknown) =>
  app.request(path, {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** The seeded users the cases below act as: uma owns acme-data, g.kaur administers it. */
const OWNER = "uma@acme.com";
const ADMIN = "g.kaur@acme.com";
/** A workspace member whose only grant on acme-analytics is `viewer`. */
const VIEWER = "bi-finance@acme.com";
/** A workspace member granted `developer` on acme-analytics. */
const DEVELOPER = "m.reyes@acme.com";
/** The member the owner-only cases promote and then put back. */
const TARGET = "z.owens@acme.com";

async function userIdOf(email: string) {
  const { eq } = await import("drizzle-orm");
  const { getSystemDb, schema } = await import("../db");
  const [u] = await getSystemDb()
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);
  if (!u) throw new Error(`seed user ${email} is missing`);
  return u.id;
}

async function workspaceRoleOf(email: string) {
  const { and, eq } = await import("drizzle-orm");
  const { getSystemDb, schema } = await import("../db");
  const [ws] = await getSystemDb()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, "acme-data"))
    .limit(1);
  if (!ws) throw new Error("seed workspace acme-data is missing");
  const [m] = await getSystemDb()
    .select({ role: schema.memberships.role })
    .from(schema.memberships)
    .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(and(eq(schema.memberships.workspaceId, ws.id), eq(schema.users.email, email)))
    .limit(1);
  return m?.role ?? null;
}

/**
 * Other owners of acme-data, set aside for the last-owner step. CI runs against a branch of the
 * dev database, where the workspace can have more owners than the seed's one, so the test makes
 * the "one owner left" state itself instead of assuming it, and puts those owners back after.
 */
let ownersSetAside: string[] = [];

/** Every acme-data owner except `keep` becomes admin until `restoreOwners` runs. */
async function setAsideOtherOwners(keep: string) {
  const { and, eq, ne } = await import("drizzle-orm");
  const { getSystemDb, schema } = await import("../db");
  const [ws] = await getSystemDb()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, "acme-data"))
    .limit(1);
  if (!ws) throw new Error("seed workspace acme-data is missing");
  const others = await getSystemDb()
    .update(schema.memberships)
    .set({ role: "admin" })
    .where(
      and(
        eq(schema.memberships.workspaceId, ws.id),
        eq(schema.memberships.role, "owner"),
        ne(schema.memberships.userId, keep),
      ),
    )
    .returning({ userId: schema.memberships.userId });
  ownersSetAside = others.map((o) => o.userId);
}

async function restoreOwners() {
  if (ownersSetAside.length === 0) return;
  const { and, eq, inArray } = await import("drizzle-orm");
  const { getSystemDb, schema } = await import("../db");
  const [ws] = await getSystemDb()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, "acme-data"))
    .limit(1);
  if (!ws) return;
  await getSystemDb()
    .update(schema.memberships)
    .set({ role: "owner" })
    .where(
      and(
        eq(schema.memberships.workspaceId, ws.id),
        inArray(schema.memberships.userId, ownersSetAside),
      ),
    );
  ownersSetAside = [];
}

/**
 * The owner case sends a real invitation and sets other owners aside; put both back so the
 * database is as it was.
 */
afterAll(async () => {
  if (!(await dbReachable())) return;
  const { eq } = await import("drizzle-orm");
  const { getSystemDb, schema } = await import("../db");
  await getSystemDb().delete(schema.invites).where(eq(schema.invites.email, "new-owner@acme.com"));
  await restoreOwners();
});

describe("project role guards", () => {
  it("lets a viewer read but refuses every job and run mutation", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const viewer = await signIn(VIEWER);

    // Reads stay open to a viewer.
    expect((await get(`${base}/jobs`, viewer)).status).toBe(200);
    expect((await get(`${base}/runs`, viewer)).status).toBe(200);

    const refused = [
      await post(`${base}/jobs`, viewer, {
        name: "viewer should not get here",
        environmentSlug: "prod",
        commands: ["dbt build"],
      }),
      await put(`${base}/jobs/job_daily`, viewer, {
        name: "renamed by a viewer",
        environmentSlug: "prod",
        commands: ["dbt build"],
      }),
      await post(`${base}/jobs/job_daily/actions`, viewer, { action: "pause" }),
      await post(`${base}/jobs/job_daily/actions`, viewer, { action: "delete" }),
      await post(`${base}/jobs/job_daily/actions`, viewer, { action: "run" }),
      await post(`${base}/runs`, viewer, { jobId: "job_daily", environmentSlug: "prod" }),
      await post(`${base}/runs/run_1/actions`, viewer, { action: "cancel" }),
      await post(`${base}/runs/run_1/actions`, viewer, { action: "rerun_all" }),
    ];
    // 403 before the body is even looked at: the guard runs ahead of the handler, so an unknown
    // job or run id must still be a 403 and never a 404.
    expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403, 403, 403]);

    // The job is untouched: still enabled, still named as the seed left it.
    const jobs = (await (await get(`${base}/jobs`, viewer)).json()) as {
      jobs: { id: string; name: string }[];
    };
    expect(jobs.jobs.some((j) => j.name === "renamed by a viewer")).toBe(false);
  });

  it("puts the caller's effective project role on ProjectDetail", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const { ProjectDetail } = await import("@starfield/contracts");
    // The console hides job and run controls with this field. It has to be the
    // *effective* role: the viewer and the developer are both workspace `member`, and the owner
    // has no project grant at all — her `admin` comes from the workspace membership.
    const roleFor = async (email: string) => {
      const res = await get(base, await signIn(email));
      expect(res.status).toBe(200);
      return ProjectDetail.parse(await res.json()).role;
    };
    expect(await roleFor(VIEWER)).toBe("viewer");
    expect(await roleFor(DEVELOPER)).toBe("developer");
    expect(await roleFor(OWNER)).toBe("admin");
  });

  it("lets a developer pause and resume a job", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const dev = await signIn(DEVELOPER);
    const paused = await post(`${base}/jobs/job_daily/actions`, dev, { action: "pause" });
    expect(paused.status).toBe(200);
    const resumed = await post(`${base}/jobs/job_daily/actions`, dev, { action: "resume" });
    expect(resumed.status).toBe(200);
  });
});

describe("owner-only member actions", () => {
  it("refuses an admin the owner role and lets an owner grant it", async (ctx) => {
    if (!(await dbReachable())) return ctx.skip();
    const admin = await signIn(ADMIN);
    const owner = await signIn(OWNER);
    const targetId = await userIdOf(TARGET);
    const ownerId = await userIdOf(OWNER);
    const path = "/api/workspaces/acme-data/members/actions";

    // An admin may not mint an owner, unmake one, or invite one.
    const promote = await post(path, admin, {
      action: "set_role",
      ids: [targetId],
      role: "owner",
    });
    expect(promote.status).toBe(403);
    expect(await workspaceRoleOf(TARGET)).toBe("member");

    const demote = await post(path, admin, { action: "set_role", ids: [ownerId], role: "admin" });
    expect(demote.status).toBe(403);
    expect(await workspaceRoleOf(OWNER)).toBe("owner");

    const invite = await post(path, admin, {
      action: "invite",
      emails: ["new-owner@acme.com"],
      role: "owner",
    });
    expect(invite.status).toBe(403);

    // The rest of member management is still an admin's to do.
    const toAdmin = await post(path, admin, { action: "set_role", ids: [targetId], role: "admin" });
    expect(toAdmin.status).toBe(200);
    expect(await workspaceRoleOf(TARGET)).toBe("admin");

    // An owner may promote, and may demote the owner they made.
    const ownerPromote = await post(path, owner, {
      action: "set_role",
      ids: [targetId],
      role: "owner",
    });
    expect(ownerPromote.status).toBe(200);
    expect(await workspaceRoleOf(TARGET)).toBe("owner");

    const ownerInvite = await post(path, owner, {
      action: "invite",
      emails: ["new-owner@acme.com"],
      role: "owner",
    });
    expect(ownerInvite.status).toBe(200);

    const ownerDemote = await post(path, owner, {
      action: "set_role",
      ids: [targetId],
      role: "member",
    });
    expect(ownerDemote.status).toBe(200);
    expect(await workspaceRoleOf(TARGET)).toBe("member");

    // Down to one owner: that owner cannot demote themself out of the role.
    await setAsideOtherOwners(ownerId);
    const lastOwner = await post(path, owner, {
      action: "set_role",
      ids: [ownerId],
      role: "admin",
    });
    expect(lastOwner.status).toBe(409);
    expect(((await lastOwner.json()) as { message: string }).message).toMatch(
      /at least one owner/i,
    );
    expect(await workspaceRoleOf(OWNER)).toBe("owner");
  });
});
