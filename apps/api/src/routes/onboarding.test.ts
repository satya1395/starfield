import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { getSystemDb, schema } from "../db";

/**
 * The front door against TEST_DATABASE_URL: slug checks, creating a workspace (owner
 * membership + settings row), the three invitation states, and accepting one. Every row this
 * file makes is namespaced `fd-` / `frontdoor+` and removed in afterAll, so a re-run is clean.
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

let reachable = false;
/** Emails the test signs in as; users are created here, not by the seed. */
const OWNER = "frontdoor+owner@acme.com";
const INVITEE = "frontdoor+invitee@acme.com";
const OTHER = "frontdoor+other@acme.com";
const INVITER = "frontdoor+inviter@acme.com";
const emails = [OWNER, INVITEE, OTHER, INVITER];

let inviterId = "";
let hostWorkspaceId = "";
let hostProjectId = "";

beforeAll(async () => {
  try {
    const db = getSystemDb();
    await db.execute("select 1");
    reachable = true;
  } catch (e) {
    // A configured test database must work; only an unconfigured one may skip.
    if (process.env.TEST_DATABASE_URL) throw e;
    reachable = false;
    return;
  }
  const db = getSystemDb();
  const must = <T>(v: T | undefined, what: string): T => {
    if (v === undefined) throw new Error(`fixture ${what} missing`);
    return v;
  };
  const users = await db
    .insert(schema.users)
    .values(emails.map((email) => ({ email, name: `Front Door ${email.split("+")[1]}` })))
    .onConflictDoNothing()
    .returning();
  inviterId =
    users.find((u) => u.email === INVITER)?.id ??
    must(
      (await db.select().from(schema.users).where(eq(schema.users.email, INVITER)).limit(1))[0],
      "inviter",
    ).id;
  // A workspace the invitations point at, with one project to grant.
  const [ws] = await db
    .insert(schema.workspaces)
    .values({ slug: "fd-host", name: "Front Door Host" })
    .onConflictDoUpdate({ target: schema.workspaces.slug, set: { name: "Front Door Host" } })
    .returning();
  hostWorkspaceId = must(ws, "host workspace").id;
  const [project] = await db
    .insert(schema.projects)
    .values({
      workspaceId: hostWorkspaceId,
      slug: "fd-project",
      name: "Front Door Project",
      repoFullName: "acme/front-door",
      ownerTeam: "data",
    })
    .onConflictDoNothing()
    .returning();
  hostProjectId =
    project?.id ??
    must(
      (
        await db
          .select()
          .from(schema.projects)
          .where(
            and(
              eq(schema.projects.workspaceId, hostWorkspaceId),
              eq(schema.projects.slug, "fd-project"),
            ),
          )
          .limit(1)
      )[0],
      "host project",
    ).id;
  await db.insert(schema.invites).values([
    {
      workspaceId: hostWorkspaceId,
      projectId: hostProjectId,
      email: INVITEE,
      role: "member",
      token: "fd-token-ok",
      invitedBy: inviterId,
      grants: [{ projectId: hostProjectId, role: "developer" }],
    },
    {
      workspaceId: hostWorkspaceId,
      projectId: hostProjectId,
      email: INVITEE,
      role: "member",
      token: "fd-token-expired",
      invitedBy: inviterId,
      expiresAt: new Date(Date.now() - 86_400_000),
    },
    {
      workspaceId: hostWorkspaceId,
      projectId: hostProjectId,
      email: INVITEE,
      role: "member",
      token: "fd-token-decline",
      invitedBy: inviterId,
      grants: [{ projectId: hostProjectId, role: "developer" }],
    },
    {
      workspaceId: hostWorkspaceId,
      projectId: hostProjectId,
      email: INVITEE,
      role: "member",
      token: "fd-token-decline-mismatch",
      invitedBy: inviterId,
      grants: [{ projectId: hostProjectId, role: "developer" }],
    },
  ]);
});

afterAll(async () => {
  if (!reachable) return;
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, "fd-host"));
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, "fd-new-workspace"));
  for (const email of emails) await db.delete(schema.users).where(eq(schema.users.email, email));
});

describe("front door", () => {
  it("reports whether a slug is free", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(OWNER);
    const taken = await s.call("/api/workspaces/slug-available?slug=fd-host");
    expect(await taken.json()).toMatchObject({ available: false, reason: "Already taken" });
    const free = await s.call("/api/workspaces/slug-available?slug=fd-new-workspace");
    expect(await free.json()).toMatchObject({ available: true, reason: "" });
    const reserved = await s.call("/api/workspaces/slug-available?slug=new");
    expect(await reserved.json()).toMatchObject({ available: false, reason: "Reserved" });
    const malformed = await s.call("/api/workspaces/slug-available?slug=Not%20A%20Slug");
    expect(((await malformed.json()) as { available: boolean }).available).toBe(false);
  });

  it("creates a workspace with an owner membership and a settings row", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(OWNER);
    const res = await s.call("/api/workspaces", {
      method: "POST",
      body: JSON.stringify({
        name: "Front Door New",
        slug: "fd-new-workspace",
        timezone: "America/Los_Angeles",
        joinPolicy: "domain",
      }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ slug: "fd-new-workspace", name: "Front Door New" });

    const db = getSystemDb();
    const [ws] = await db
      .select()
      .from(schema.workspaces)
      .where(eq(schema.workspaces.slug, "fd-new-workspace"));
    expect(ws?.timezone).toBe("America/Los_Angeles");
    expect(ws?.joinPolicy).toBe("domain");
    expect(ws?.joinDomain).toBe("acme.com");
    const members = await db
      .select({ role: schema.memberships.role, email: schema.users.email })
      .from(schema.memberships)
      .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
      .where(eq(schema.memberships.workspaceId, ws?.id ?? ""));
    expect(members).toEqual([{ role: "owner", email: OWNER }]);
    const settings = await db
      .select()
      .from(schema.workspaceSettings)
      .where(eq(schema.workspaceSettings.workspaceId, ws?.id ?? ""));
    expect(settings).toHaveLength(1);
    expect(settings[0]?.sso.jit).toBe(true);

    // The new workspace is the one /api/me now reports for its owner.
    const me = await s.call("/api/me");
    expect(((await me.json()) as { workspaces: unknown[] }).workspaces).toContainEqual(
      expect.objectContaining({ slug: "fd-new-workspace", role: "owner" }),
    );

    // A second attempt on the same slug is refused, not a duplicate.
    const again = await s.call("/api/workspaces", {
      method: "POST",
      body: JSON.stringify({
        name: "Front Door New",
        slug: "fd-new-workspace",
        timezone: "UTC",
        joinPolicy: "invite",
      }),
    });
    expect(again.status).toBe(400);
  });

  it("reads an invitation as ok for the invited address", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(INVITEE);
    const res = await s.call("/api/invites/fd-token-ok");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roleDescription: string };
    expect(body).toMatchObject({
      state: "ok",
      email: INVITEE,
      signedInAs: INVITEE,
      role: "member",
      workspace: { slug: "fd-host", name: "Front Door Host" },
      projects: [{ slug: "fd-project", role: "developer" }],
    });
    expect(body.roleDescription).not.toBe("");

    const pending = await s.call("/api/me/invites");
    expect(await pending.json()).toContainEqual(
      expect.objectContaining({ token: "fd-token-ok", workspaceName: "Front Door Host" }),
    );
  });

  it("reads an invitation for a signed-out visitor, so sign-in can name the inviter", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await app.request("/api/invites/fd-token-ok");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      state: "ok",
      signedInAs: "",
      inviter: { name: "Front Door inviter@acme.com" },
      workspace: { name: "Front Door Host" },
    });
    // Accepting still needs a session.
    expect((await app.request("/api/invites/fd-token-ok/accept", { method: "POST" })).status).toBe(
      401,
    );
    expect((await app.request("/api/invites/no-such-token")).status).toBe(404);
  });

  it("reads the same invitation as a mismatch for another address", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(OTHER);
    const res = await s.call("/api/invites/fd-token-ok");
    expect(await res.json()).toMatchObject({
      state: "mismatch",
      email: INVITEE,
      signedInAs: OTHER,
    });
    // …and it cannot be accepted by them.
    const accept = await s.call("/api/invites/fd-token-ok/accept", { method: "POST" });
    expect(accept.status).toBe(400);
    // Nothing is waiting for them either.
    expect(await (await s.call("/api/me/invites")).json()).toEqual([]);
  });

  it("reports an out-of-date invitation as expired and notifies the inviter", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(INVITEE);
    const res = await s.call("/api/invites/fd-token-expired");
    expect(await res.json()).toMatchObject({ state: "expired" });
    const accept = await s.call("/api/invites/fd-token-expired/accept", { method: "POST" });
    expect(accept.status).toBe(400);

    const renew = await s.call("/api/invites/fd-token-expired/request-renewal", { method: "POST" });
    expect(renew.status).toBe(200);
    const notes = await getSystemDb()
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.userId, inviterId));
    expect(notes.map((n) => n.rule)).toContain("invite.renewal");
  });

  it("accepts an invitation, creating the membership and the project grants", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(INVITEE);
    const res = await s.call("/api/invites/fd-token-ok/accept", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ workspaceSlug: "fd-host", projectSlug: "fd-project" });

    const db = getSystemDb();
    const [user] = await db.select().from(schema.users).where(eq(schema.users.email, INVITEE));
    const memberships = await db
      .select()
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.workspaceId, hostWorkspaceId),
          eq(schema.memberships.userId, user?.id ?? ""),
        ),
      );
    expect(memberships).toHaveLength(1);
    expect(memberships[0]?.role).toBe("member");
    const grants = await db
      .select()
      .from(schema.projectGrants)
      .where(eq(schema.projectGrants.userId, user?.id ?? ""));
    expect(grants.map((g) => [g.projectId, g.role])).toEqual([[hostProjectId, "developer"]]);

    // Used up: the link now reads as accepted and stops working.
    expect(await (await s.call("/api/invites/fd-token-ok")).json()).toMatchObject({
      state: "accepted",
    });
    expect((await s.call("/api/invites/fd-token-ok/accept", { method: "POST" })).status).toBe(400);
  });

  it("declines an invitation for the invited address and notifies the inviter", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(INVITEE);
    const res = await s.call("/api/invites/fd-token-decline/decline", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // The link now reads as declined, not expired or accepted, and stays that way.
    expect(await (await s.call("/api/invites/fd-token-decline")).json()).toMatchObject({
      state: "declined",
    });
    const again = await s.call("/api/invites/fd-token-decline/decline", { method: "POST" });
    expect(again.status).toBe(400);

    const notes = await getSystemDb()
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.userId, inviterId));
    expect(notes.map((n) => n.rule)).toContain("invite.declined");
  });

  it("refuses to let another address decline someone else's invitation", async (ctx) => {
    if (!reachable) return ctx.skip();
    const s = session();
    await s.signIn(OTHER);
    const res = await s.call("/api/invites/fd-token-decline-mismatch/decline", { method: "POST" });
    expect(res.status).toBe(400);
    // Untouched: still reads as ok for the address it was actually sent to.
    const invited = session();
    await invited.signIn(INVITEE);
    expect(
      await (await invited.call("/api/invites/fd-token-decline-mismatch")).json(),
    ).toMatchObject({ state: "ok" });
  });

  it("lists only outstanding invitations as pending once others are accepted, declined or expired", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    // Runs after the accept and decline tests above: fd-token-ok is accepted, fd-token-decline
    // is declined and fd-token-expired has lapsed, so each one is history, not pending.
    const all = await db
      .select()
      .from(schema.invites)
      .where(eq(schema.invites.workspaceId, hostWorkspaceId));
    const byToken = new Map(all.map((i) => [i.token, i]));
    expect(byToken.get("fd-token-ok")?.acceptedAt).not.toBeNull();
    expect(byToken.get("fd-token-decline")?.declinedAt).not.toBeNull();
    const now = Date.now();
    const outstanding = all.filter(
      (i) => !i.acceptedAt && !i.declinedAt && i.expiresAt.getTime() > now,
    );
    expect(outstanding.length).toBeLessThan(all.length);

    // The inviter administers the host workspace, so both admin screens are readable.
    const [inviterMembership] = await db
      .insert(schema.memberships)
      .values({ workspaceId: hostWorkspaceId, userId: inviterId, role: "admin", identity: "local" })
      .onConflictDoNothing()
      .returning();
    expect(inviterMembership ?? true).toBeTruthy();
    const admin = session();
    await admin.signIn(INVITER);

    const project = await admin.call(
      "/api/workspaces/fd-host/projects/fd-project/settings/members",
    );
    expect(project.status).toBe(200);
    const { pending } = (await project.json()) as { pending: { email: string }[] };
    expect(pending).toHaveLength(outstanding.filter((i) => i.projectId === hostProjectId).length);

    const overview = await admin.call("/api/workspaces/fd-host/members-page");
    expect(overview.status).toBe(200);
    expect(((await overview.json()) as { pendingInvites: number }).pendingInvites).toBe(
      outstanding.length,
    );

    // The invitee is no longer offered links that cannot be used.
    const invitee = session();
    await invitee.signIn(INVITEE);
    const mine = (await (await invitee.call("/api/me/invites")).json()) as { token: string }[];
    const tokens = mine.map((i) => i.token);
    for (const used of ["fd-token-ok", "fd-token-decline", "fd-token-expired"])
      expect(tokens).not.toContain(used);
  });
});
