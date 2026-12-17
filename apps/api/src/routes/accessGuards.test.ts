import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { createApp as CreateApp } from "../app";
import type { getSystemDb as GetSystemDb, schema as Schema } from "../db";

/**
 * The workspace and project guards a code review found missing: credentials that could be shared
 * or half-saved, owners that could disappear, grants and requests that crossed workspaces, and
 * settings actions that reported success without doing anything.
 *
 * Needs TEST_DATABASE_URL (see apps/api/CLAUDE.md); skips without a reachable database.
 */

const WS = "guards-workspace";
const OWNER = "guards+owner@acme.com";
const OWNER2 = "guards+owner2@acme.com";
const ADMIN = "guards+admin@acme.com";
const MEMBER = "guards+member@acme.com";
const OUTSIDER = "guards+outsider@acme.com";

let reachable = false;
let app: ReturnType<typeof CreateApp>;
let db: ReturnType<typeof GetSystemDb>;
let schema: typeof Schema;
let workspaceId = "";
const userIds: Record<string, string> = {};
const secretsFile = join(mkdtempSync(join(tmpdir(), "starfield-guards-")), "secrets.json");
const storedSecrets = (): Record<string, Record<string, unknown>> => {
  try {
    return JSON.parse(readFileSync(secretsFile, "utf8"));
  } catch {
    return {};
  }
};

function session() {
  const jar: string[] = [];
  const call = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await app.request(path, {
      method: init.method ?? "GET",
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: {
        cookie: jar.join("; "),
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      },
    });
    const set = res.headers.get("set-cookie");
    if (set) jar.push(set.split(";")[0] as string);
    return res;
  };
  return {
    call,
    async signIn(email: string) {
      const res = await call("/api/auth/dev-login", { method: "POST", body: { email } });
      if (res.status !== 200) throw new Error(`dev-login ${email} failed: ${res.status}`);
      return this;
    },
  };
}
type Session = ReturnType<typeof session>;
let owner: Session;
let owner2: Session;
let admin: Session;

const api = (path: string) => `/api/workspaces/${WS}${path}`;
const postgres = (name: string, allowedProjects: string[] | null = null, password?: string) => ({
  name,
  details: {
    type: "Postgres",
    host: "db.internal",
    port: 5432,
    database: "analytics",
    user: "dbt",
  },
  ...(password ? { secrets: { password } } : {}),
  allowedProjects,
});
const project = (name: string, connectionId: string, job: unknown = null) => ({
  name,
  repo: `acme/${name}`,
  branch: "main",
  subdirectory: "/",
  ownerTeamId: "data-team",
  environments: [
    { name: "Production", kind: "production", connectionId, schema: "analytics", threads: 4 },
  ],
  job,
  runNow: false,
  docs: false,
});

async function membership(email: string) {
  const [m] = await db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.workspaceId, workspaceId),
        eq(schema.memberships.userId, userIds[email] as string),
      ),
    );
  return m;
}

beforeAll(async () => {
  // Credentials written by these tests go to a throwaway file, not the developer's dev map.
  process.env.RUNNER_SECRETS_FILE = secretsFile;
  vi.resetModules();
  const appMod = await import("../app");
  const dbMod = await import("../db");
  app = appMod.createApp();
  db = dbMod.getSystemDb();
  schema = dbMod.schema;
  try {
    await db.execute("select 1");
    reachable = true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return;
  }
  for (const email of [OWNER, OWNER2, ADMIN, MEMBER, OUTSIDER]) {
    const [u] = await db
      .insert(schema.users)
      .values({ email, name: email.split("@")[0] as string })
      .onConflictDoUpdate({ target: schema.users.email, set: { updatedAt: new Date() } })
      .returning();
    userIds[email] = u?.id as string;
  }
  owner = await session().signIn(OWNER);
  const made = await owner.call("/api/workspaces", {
    method: "POST",
    body: { name: "Guards workspace", slug: WS, timezone: "UTC", joinPolicy: "invite" },
  });
  if (made.status !== 201) throw new Error(`could not create ${WS}: ${made.status}`);
  const [ws] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.slug, WS));
  workspaceId = ws?.id as string;
  // Plan limits are covered elsewhere; these tests create several projects and connections.
  await db
    .update(schema.workspaces)
    .set({ plan: "team" })
    .where(eq(schema.workspaces.id, workspaceId));
  await db.insert(schema.memberships).values([
    { workspaceId, userId: userIds[OWNER2] as string, role: "owner" },
    { workspaceId, userId: userIds[ADMIN] as string, role: "admin" },
    { workspaceId, userId: userIds[MEMBER] as string, role: "member", groups: ["analysts"] },
  ]);
  owner2 = await session().signIn(OWNER2);
  admin = await session().signIn(ADMIN);
});

afterAll(async () => {
  if (!reachable) return;
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, WS));
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, `${WS}-other`));
});

describe("credentials", () => {
  it("names secrets by immutable IDs, so a reused workspace and connection name shares nothing", async () => {
    if (!reachable) return;
    const res = await owner.call(api("/connections"), {
      method: "POST",
      body: postgres("warehouse", null, "first-password"),
    });
    expect(res.status).toBe(201);
    const [cn] = await db
      .select()
      .from(schema.connections)
      .where(
        and(
          eq(schema.connections.workspaceId, workspaceId),
          eq(schema.connections.slug, "warehouse"),
        ),
      );
    expect(cn?.secretArn).toContain(workspaceId);
    expect(cn?.secretArn).not.toContain(WS);
    expect(storedSecrets()[cn?.secretArn as string]).toEqual({ password: "first-password" });
  });

  it("writes new credentials to a new secret and removes the old one only after commit", async () => {
    if (!reachable) return;
    const [before] = await db
      .select()
      .from(schema.connections)
      .where(
        and(
          eq(schema.connections.workspaceId, workspaceId),
          eq(schema.connections.slug, "warehouse"),
        ),
      );
    const res = await owner.call(api("/connections/warehouse"), {
      method: "PUT",
      body: { secrets: { password: "second-password" } },
    });
    expect(res.status).toBe(200);
    const [after] = await db
      .select()
      .from(schema.connections)
      .where(eq(schema.connections.id, before?.id as string));
    expect(after?.secretArn).not.toBe(before?.secretArn);
    const stored = storedSecrets();
    expect(stored[after?.secretArn as string]).toEqual({ password: "second-password" });
    expect(stored[before?.secretArn as string]).toBeUndefined();
  });

  it("leaves the stored credentials alone when the update fails", async () => {
    if (!reachable) return;
    const [before] = await db
      .select()
      .from(schema.connections)
      .where(
        and(
          eq(schema.connections.workspaceId, workspaceId),
          eq(schema.connections.slug, "warehouse"),
        ),
      );
    // A type change is refused after nothing has been written.
    const res = await owner.call(api("/connections/warehouse"), {
      method: "PUT",
      body: {
        secrets: { password: "third-password" },
        details: { type: "DuckDB", path: "x.duckdb" },
      },
    });
    expect(res.status).toBe(400);
    const [after] = await db
      .select()
      .from(schema.connections)
      .where(eq(schema.connections.id, before?.id as string));
    expect(after?.secretArn).toBe(before?.secretArn);
    expect(storedSecrets()[after?.secretArn as string]).toEqual({ password: "second-password" });
  });

  it("records channel creation with an audit tag the audit log can read", async () => {
    if (!reachable) return;
    const made = await owner.call(api("/channels"), {
      method: "POST",
      body: {
        kind: "slack",
        name: "data-alerts",
        target: "#data",
        secret: "https://hooks.example/x",
      },
    });
    expect(made.status).toBe(201);
    const audit = await owner.call(api("/audit"));
    expect(audit.status).toBe(200);
    const body = (await audit.json()) as { events: { tag: string }[] };
    expect(body.events.some((e) => e.tag === "CHANNEL")).toBe(true);
  });
});

describe("projects and environments", () => {
  it("refuses an unknown connection instead of picking another warehouse", async () => {
    if (!reachable) return;
    const res = await owner.call(api("/projects"), {
      method: "POST",
      body: project("p-unknown", "no-such-connection"),
    });
    expect(res.status).toBe(400);
    const rows = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.slug, "p-unknown"));
    expect(rows).toHaveLength(0);
  });

  it("keeps a restricted connection away from projects it does not allow", async () => {
    if (!reachable) return;
    await owner.call(api("/connections"), {
      method: "POST",
      body: postgres("finance-wh", ["p-finance"]),
    });
    const refused = await owner.call(api("/projects"), {
      method: "POST",
      body: project("p-marketing", "finance-wh"),
    });
    expect(refused.status).toBe(400);
    const ok = await owner.call(api("/projects"), {
      method: "POST",
      body: project("p-main", "warehouse", {
        name: "nightly",
        commands: ["dbt build"],
        trigger: "daily",
        cron: "0 6 * * *",
        channelIds: [],
      }),
    });
    expect(ok.status).toBe(201);
    const env = await owner.call(api("/projects/p-main/environments"), {
      method: "POST",
      body: {
        name: "Finance",
        kind: "custom",
        connectionId: "finance-wh",
        schema: "fin",
        size: "S",
        threads: 4,
      },
    });
    expect(env.status).toBe(400);
  });

  it("stores the next run as a timestamp, not a fixed label", async () => {
    if (!reachable) return;
    const [p] = await db.select().from(schema.projects).where(eq(schema.projects.slug, "p-main"));
    const [job] = await db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.projectId, p?.id as string));
    expect(job?.nextRunAt).toBeInstanceOf(Date);
    expect(job?.nextRunAt?.getUTCHours()).toBe(6);
  });

  it("refuses to promote an unknown environment and keeps production", async () => {
    if (!reachable) return;
    const res = await owner.call(api("/projects/p-main/environments/actions"), {
      method: "POST",
      body: { action: "set_production", id: "nope" },
    });
    expect(res.status).toBe(404);
    const [p] = await db.select().from(schema.projects).where(eq(schema.projects.slug, "p-main"));
    const envs = await db
      .select()
      .from(schema.environments)
      .where(eq(schema.environments.projectId, p?.id as string));
    expect(envs.filter((e) => e.kind === "production")).toHaveLength(1);
  });

  it("shows the current production environment on Home after a promotion", async () => {
    if (!reachable) return;
    const made = await owner.call(api("/projects/p-main/environments"), {
      method: "POST",
      body: {
        name: "Analytics",
        kind: "custom",
        connectionId: "warehouse",
        schema: "a2",
        size: "S",
        threads: 4,
      },
    });
    expect(made.status).toBe(201);
    const promoted = await owner.call(api("/projects/p-main/environments/actions"), {
      method: "POST",
      body: { action: "set_production", id: "analytics" },
    });
    expect(promoted.status).toBe(200);
    const removed = await owner.call(api("/projects/p-main/environments/actions"), {
      method: "POST",
      body: { action: "delete", id: "prod" },
    });
    expect(removed.status).toBe(200);
    expect((await owner.call(api("/projects/p-main/home"))).status).toBe(200);
  });

  it("creates only tokens that can authenticate", async () => {
    if (!reachable) return;
    // A project token needs a scope a route accepts (metrics:read); nothing else is stored.
    const project = await owner.call(api("/projects/p-main/settings/actions"), {
      method: "POST",
      body: { action: "create_token", tokenName: "ci" },
    });
    expect(project.status).toBe(400);
    // No route accepts a workspace token yet.
    const workspace = await owner.call(api("/settings/actions"), {
      method: "POST",
      body: { action: "create_token", tokenName: "ci" },
    });
    expect(workspace.status).toBe(501);
    const tokens = await db
      .select()
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.workspaceId, workspaceId));
    expect(tokens).toHaveLength(0);
  });

  it("grants project access only to members of the workspace", async () => {
    if (!reachable) return;
    const res = await owner.call(api("/projects/p-main/settings/actions"), {
      method: "POST",
      body: { action: "add_member", memberId: userIds[OUTSIDER], role: "viewer" },
    });
    expect(res.status).toBe(400);
    const grants = await db
      .select()
      .from(schema.projectGrants)
      .where(eq(schema.projectGrants.userId, userIds[OUTSIDER] as string));
    expect(grants).toHaveLength(0);
  });

  it("deletes a project from its settings", async () => {
    if (!reachable) return;
    await owner.call(api("/projects"), { method: "POST", body: project("p-doomed", "warehouse") });
    const res = await owner.call(api("/projects/p-doomed/settings/actions"), {
      method: "POST",
      body: { action: "delete" },
    });
    expect(res.status).toBe(200);
    const rows = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.slug, "p-doomed"));
    expect(rows).toHaveLength(0);
  });
});

describe("members", () => {
  it("gives a group mapped to all projects access to every project, including new ones", async () => {
    if (!reachable) return;
    const member = await session().signIn(MEMBER);
    expect((await member.call(api("/projects/p-main/home"))).status).toBe(403);
    await db.insert(schema.groups).values({ workspaceId, name: "analysts" });
    const mapped = await owner.call(api("/members/actions"), {
      method: "POST",
      body: { action: "add_mapping", groupId: "analysts", project: "all projects", role: "viewer" },
    });
    expect(mapped.status).toBe(200);
    expect((await member.call(api("/projects/p-main/home"))).status).toBe(200);
    await owner.call(api("/projects"), { method: "POST", body: project("p-later", "warehouse") });
    expect((await member.call(api("/projects/p-later/home"))).status).toBe(200);
  });

  it("does not let an admin deactivate an owner", async () => {
    if (!reachable) return;
    const res = await admin.call(api("/members/actions"), {
      method: "POST",
      body: { action: "deactivate", ids: [userIds[OWNER]] },
    });
    expect(res.status).toBe(403);
    expect((await membership(OWNER))?.deprovisionedAt).toBeNull();
  });

  it("keeps one owner when two owners demote each other at the same moment", async () => {
    if (!reachable) return;
    const [a, b] = await Promise.all([
      owner.call(api("/members/actions"), {
        method: "POST",
        body: { action: "set_role", ids: [userIds[OWNER2]], role: "admin" },
      }),
      owner2.call(api("/members/actions"), {
        method: "POST",
        body: { action: "set_role", ids: [userIds[OWNER]], role: "admin" },
      }),
    ]);
    // The workspace row lock applies them one after the other. The second is refused, either
    // because its sender is no longer an owner (403) or because one owner is left (409).
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect([403, 409]).toContain(statuses[1]);
    const owners = await db
      .select()
      .from(schema.memberships)
      .where(
        and(eq(schema.memberships.workspaceId, workspaceId), eq(schema.memberships.role, "owner")),
      );
    expect(owners).toHaveLength(1);
  });

  it("only approves access requests from its own workspace", async () => {
    if (!reachable) return;
    const other = await owner.call("/api/workspaces", {
      method: "POST",
      body: { name: "Guards other", slug: `${WS}-other`, timezone: "UTC", joinPolicy: "invite" },
    });
    expect(other.status).toBe(201);
    const [ws2] = await db
      .select()
      .from(schema.workspaces)
      .where(eq(schema.workspaces.slug, `${WS}-other`));
    const [request] = await db
      .insert(schema.accessRequests)
      .values({
        workspaceId: ws2?.id as string,
        email: "someone@acme.com",
        requester: "Someone",
        projectSlug: "workspace",
        role: "viewer",
      })
      .returning();
    const res = await owner.call(api("/members/actions"), {
      method: "POST",
      body: { action: "deny", requestId: request?.id },
    });
    expect(res.status).toBe(200);
    const still = await db
      .select()
      .from(schema.accessRequests)
      .where(eq(schema.accessRequests.id, request?.id as string));
    expect(still).toHaveLength(1);
  });
});
