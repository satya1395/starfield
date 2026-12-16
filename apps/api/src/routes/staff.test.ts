import { StaffWorkspaceDetail, StaffWorkspaceList } from "@starfield/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The support surface.
 *
 * What these cases are for, in order of how much they would cost to get wrong:
 *
 *  1. **The door.** `/api/staff/*` is 404 on a stage with no `STAFF_API_TOKEN`, 401 with the
 *     wrong one, and 401 for a signed-in user — including the workspace's own owner — who
 *     presents a perfectly good session cookie and no bearer. A session must never be a way in.
 *  2. **The blast radius.** Nothing the list or the detail returns may carry a secret ARN, a
 *     credential, a connection detail or a warehouse identifier. Asserted against the raw
 *     response text, not the parsed object, so a field added later is caught too.
 *  3. **The knobs actually move the limits.** A PATCH of `projects` changes what
 *     `assertCanCreateProject` allows; `pause-runs` makes the real "Run now" route refuse with
 *     402 and `resume-runs` puts it back.
 *  4. **The paper trail.** Every mutation leaves an `audit_events` row in the workspace's own
 *     workspace, labelled "starfield staff".
 *
 * `env.ts` parses `process.env` once per module registry, so the token is set (or unset) and
 * `vi.resetModules()` called before each `await import("../app")` — the rule in apps/api/CLAUDE.md
 * and the 2026-09-15 CI flake it comes from. That is also how case 1's "no token configured"
 * variant gets an app built from an empty environment while the rest of the file has one.
 */
const TOKEN = "placeholder-staff-token-for-these-tests";
const OWNER = "staff+owner@acme.com";
const SLUG = "staff-new49";

type App = ReturnType<typeof import("../app").createApp>;

/** Built with STAFF_API_TOKEN set: the app every case but the first one talks to. */
let app: App;
/** Built with STAFF_API_TOKEN empty: the stage that never had the secret. */
let closedApp: App;
let reachable = false;
let workspaceId = "";
let ownerCookie = "";

/** Every staff route, so the door cases cover the surface and not one lucky path. */
const ROUTES: { method: string; path: string; body?: unknown }[] = [
  { method: "GET", path: "/api/staff/workspaces" },
  { method: "GET", path: `/api/staff/workspaces/${SLUG}` },
  { method: "PATCH", path: `/api/staff/workspaces/${SLUG}/overrides`, body: { projects: 9 } },
  { method: "POST", path: `/api/staff/workspaces/${SLUG}/extend-trial`, body: { days: 7 } },
  { method: "POST", path: `/api/staff/workspaces/${SLUG}/pause-runs`, body: {} },
  { method: "POST", path: `/api/staff/workspaces/${SLUG}/resume-runs`, body: {} },
];

function callWith(target: App) {
  return (
    route: { method: string; path: string; body?: unknown },
    headers: Record<string, string> = {},
  ) =>
    target.request(route.path, {
      method: route.method,
      headers: { ...(route.body ? { "content-type": "application/json" } : {}), ...headers },
      ...(route.body ? { body: JSON.stringify(route.body) } : {}),
    });
}

const staff = (route: { method: string; path: string; body?: unknown }) =>
  callWith(app)(route, { authorization: `Bearer ${TOKEN}` });

beforeAll(async () => {
  // The closed stage first, in its own registry: no token at all.
  process.env.STAFF_API_TOKEN = "";
  vi.resetModules();
  closedApp = (await import("../app")).createApp();
  (await import("../lib/requestLog")).setRequestLogSinkForTests(() => {});

  process.env.STAFF_API_TOKEN = TOKEN;
  vi.resetModules();
  app = (await import("../app")).createApp();
  // A fresh registry brings a fresh request log with it; test-setup's sink was installed in the
  // one this file replaced, so put it back or every request prints a line.
  (await import("../lib/requestLog")).setRequestLogSinkForTests(() => {});

  const { getSystemDb, schema } = await import("../db");
  try {
    await getSystemDb().execute("select 1");
    reachable = true;
  } catch (e) {
    if (process.env.TEST_DATABASE_URL) throw e;
    return;
  }

  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, SLUG));
  await db
    .insert(schema.users)
    .values({ email: OWNER, name: "Staff Case Owner" })
    .onConflictDoNothing();
  // The workspace is created through the product's own front door, so it starts on a real trial.
  const login = await app.request("/api/auth/dev-login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: OWNER }),
  });
  ownerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  if (!ownerCookie) throw new Error(`dev login failed for ${OWNER}: ${login.status}`);
  const created = await app.request("/api/workspaces", {
    method: "POST",
    headers: { cookie: ownerCookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "Staff Case", slug: SLUG, timezone: "UTC", joinPolicy: "invite" }),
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
  const { getSystemDb, schema } = await import("../db");
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(eq(schema.workspaces.slug, SLUG));
  await db.delete(schema.users).where(eq(schema.users.email, OWNER));
});

/** The workspace row as the database holds it now, overrides included. */
async function row() {
  const { getSystemDb, schema } = await import("../db");
  const [ws] = await getSystemDb()
    .select()
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, workspaceId))
    .limit(1);
  if (!ws) throw new Error("fixture workspace is gone");
  return ws;
}

/** Staff audit rows for the fixture workspace, newest first. */
async function staffAudit() {
  const { getSystemDb, schema } = await import("../db");
  return getSystemDb()
    .select({ text: schema.auditEvents.text, label: schema.auditEvents.actorLabel })
    .from(schema.auditEvents)
    .where(
      and(
        eq(schema.auditEvents.workspaceId, workspaceId),
        eq(schema.auditEvents.actorLabel, "starfield staff"),
      ),
    );
}

describe("the staff door", () => {
  it("does not exist on a stage with no STAFF_API_TOKEN", async () => {
    for (const route of ROUTES) {
      // Even with the token another stage uses: the surface is closed, not guarded.
      const res = await callWith(closedApp)(route, { authorization: `Bearer ${TOKEN}` });
      expect(res.status, `${route.method} ${route.path}`).toBe(404);
    }
  });

  it("refuses a missing or wrong bearer token with 401", async () => {
    for (const route of ROUTES) {
      const attempts: Record<string, string>[] = [
        {},
        { authorization: "Bearer nope" },
        { authorization: "Bearer " },
      ];
      for (const headers of attempts) {
        const res = await callWith(app)(route, headers);
        expect(res.status, `${route.method} ${route.path}`).toBe(401);
        expect((await res.json()) as { message?: string }).toEqual({
          message: "Staff token rejected",
        });
      }
    }
  });

  it("refuses a valid user session that presents no staff token", async (ctx) => {
    if (!reachable) return ctx.skip();
    // This cookie is the owner of the very workspace the route names, and it still gets 401:
    // a session is not a credential here, so the console cannot be reached from a browser tab.
    for (const route of ROUTES) {
      const res = await callWith(app)(route, { cookie: ownerCookie });
      expect(res.status, `${route.method} ${route.path}`).toBe(401);
    }
  });
});

/** Fields that must never appear in a staff response, whatever shape it grows into. */
const FORBIDDEN = [
  "secretArn",
  "secret_arn",
  "credential",
  "password",
  "token",
  "runnerTokenHash",
  "connectionDetails",
  "account",
];

describe("what the console may see", () => {
  it("lists workspaces without a secret, a credential or a warehouse detail", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await staff({ method: "GET", path: `/api/staff/workspaces?pageSize=200` });
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const field of FORBIDDEN) expect(text.toLowerCase()).not.toContain(field.toLowerCase());
    const list = StaffWorkspaceList.parse(JSON.parse(text));
    const mine = list.workspaces.find((w) => w.slug === SLUG);
    expect(mine).toBeDefined();
    expect(mine?.plan).toBe("trial");
    expect(mine?.ownerEmail).toBe(OWNER);
    expect(mine?.github).toBe("none");
    expect(mine?.projects).toBe(0);
    expect(mine?.hasOverrides).toBe(false);
  });

  it("shows one workspace with its overrides and the limits in force", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await staff({ method: "GET", path: `/api/staff/workspaces/${SLUG}` });
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const field of FORBIDDEN) expect(text.toLowerCase()).not.toContain(field.toLowerCase());
    const detail = StaffWorkspaceDetail.parse(JSON.parse(text));
    expect(detail.slug).toBe(SLUG);
    expect(detail.overrides).toEqual({});
    // No override yet, so the effective limits are exactly TRIAL_LIMITS.
    expect(detail.effective.projects.limit).toBe(3);
    expect(detail.effective.computeMinutes.limit).toBe(100);
    expect(detail.members).toBe(1);
  });

  it("404s on a slug that is not a workspace", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await staff({ method: "GET", path: "/api/staff/workspaces/no-such-workspace" });
    expect(res.status).toBe(404);
  });
});

describe("the knobs", () => {
  it("PATCH overrides changes what assertCanCreateProject allows", async (ctx) => {
    if (!reachable) return ctx.skip();
    const { assertCanCreateProject } = await import("../lib/plan");
    // Four projects' worth of environments is over the default (3 projects, 4 environments)…
    await expect(
      assertCanCreateProject(await row(), { repo: "acme/one", environments: 5 }),
    ).rejects.toMatchObject({ status: 402 });

    const res = await staff({
      method: "PATCH",
      path: `/api/staff/workspaces/${SLUG}/overrides`,
      body: { projects: 25, environments: 40, note: "override case" },
    });
    expect(res.status).toBe(200);
    const detail = StaffWorkspaceDetail.parse(await res.json());
    expect(detail.overrides).toEqual({ projects: 25, environments: 40, note: "override case" });
    expect(detail.effective.projects.limit).toBe(25);
    expect(detail.hasOverrides).toBe(true);

    // …and allowed once support says so, with no deploy in between.
    await expect(
      assertCanCreateProject(await row(), { repo: "acme/one", environments: 5 }),
    ).resolves.toBeUndefined();

    // `null` removes a key rather than setting it to null; the others are left alone.
    const cleared = await staff({
      method: "PATCH",
      path: `/api/staff/workspaces/${SLUG}/overrides`,
      body: { environments: null },
    });
    expect(StaffWorkspaceDetail.parse(await cleared.json()).overrides).toEqual({
      projects: 25,
      note: "override case",
    });
  });

  it("refuses an override the contract does not allow", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await staff({
      method: "PATCH",
      path: `/api/staff/workspaces/${SLUG}/overrides`,
      body: { plan: "free-forever" },
    });
    expect(res.status).toBe(400);
  });

  it("extends the trial from its effective end, and says so in the trail", async (ctx) => {
    if (!reachable) return ctx.skip();
    const before = StaffWorkspaceDetail.parse(
      await (await staff({ method: "GET", path: `/api/staff/workspaces/${SLUG}` })).json(),
    );
    const res = await staff({
      method: "POST",
      path: `/api/staff/workspaces/${SLUG}/extend-trial`,
      body: { days: 30 },
    });
    expect(res.status).toBe(200);
    const after = StaffWorkspaceDetail.parse(await res.json());
    expect(after.overrides.trialEndsAt).toBeTruthy();
    expect(after.trialDaysLeft ?? 0).toBe((before.trialDaysLeft ?? 0) + 30);
    // The column itself is untouched: the override is the only thing that moved.
    expect(after.trialEndsAt).toBe(before.trialEndsAt);
  });

  it("pause-runs makes Run now refuse, and resume-runs lets it through again", async (ctx) => {
    if (!reachable) return ctx.skip();
    const { assertCanRun } = await import("../lib/plan");
    await expect(assertCanRun(workspaceId)).resolves.toBeUndefined();

    const paused = await staff({
      method: "POST",
      path: `/api/staff/workspaces/${SLUG}/pause-runs`,
      body: {},
    });
    expect(StaffWorkspaceDetail.parse(await paused.json()).runsPaused).toBe(true);

    // Every run path goes through `assertCanRun` (Run now, the scheduler, the PR webhooks and
    // the sample), so this is the whole switch, not one route's.
    await expect(assertCanRun(workspaceId)).rejects.toMatchObject({
      status: 402,
      message: expect.stringContaining("paused by starfield support"),
    });

    const resumed = await staff({
      method: "POST",
      path: `/api/staff/workspaces/${SLUG}/resume-runs`,
      body: {},
    });
    const detail = StaffWorkspaceDetail.parse(await resumed.json());
    expect(detail.runsPaused).toBe(false);
    // Resuming removes the key rather than storing `false`.
    expect(Object.hasOwn(detail.overrides, "runsPaused")).toBe(false);
    await expect(assertCanRun(workspaceId)).resolves.toBeUndefined();
  });

  it("keeps every change when several arrive at once", async (ctx) => {
    if (!reachable) return ctx.skip();
    const at = `/api/staff/workspaces/${SLUG}`;
    const detail = async () =>
      StaffWorkspaceDetail.parse(await (await staff({ method: "GET", path: at })).json());
    const before = await detail();
    const trail = (await staffAudit()).length;
    const done = await Promise.all([
      staff({ method: "POST", path: `${at}/extend-trial`, body: { days: 2 } }),
      staff({ method: "PATCH", path: `${at}/overrides`, body: { projects: 7 } }),
      staff({ method: "POST", path: `${at}/pause-runs`, body: {} }),
      staff({ method: "POST", path: `${at}/extend-trial`, body: { days: 3 } }),
    ]);
    expect(done.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const after = await detail();
    expect(after.overrides).toMatchObject({ projects: 7, runsPaused: true });
    expect((after.trialDaysLeft ?? 0) - (before.trialDaysLeft ?? 0)).toBe(5);
    expect((await staffAudit()).length).toBe(trail + 4);
    await staff({ method: "POST", path: `${at}/resume-runs`, body: {} });
  });

  it("pauses runs on a paid plan too", async (ctx) => {
    if (!reachable) return ctx.skip();
    const { assertCanRun } = await import("../lib/plan");
    await staff({
      method: "PATCH",
      path: `/api/staff/workspaces/${SLUG}/overrides`,
      body: { plan: "paid", runsPaused: true },
    });
    await expect(assertCanRun(workspaceId)).rejects.toMatchObject({ status: 402 });
    // A paid plan has no limits otherwise: the pause is the only thing refusing it.
    const detail = StaffWorkspaceDetail.parse(
      await (await staff({ method: "GET", path: `/api/staff/workspaces/${SLUG}` })).json(),
    );
    expect(detail.plan).toBe("paid");
    expect(detail.effective.projects.limit).toBeNull();
    expect(detail.trialDaysLeft).toBeNull();
    await staff({
      method: "PATCH",
      path: `/api/staff/workspaces/${SLUG}/overrides`,
      body: { plan: null, runsPaused: null },
    });
  });
});

describe("the paper trail", () => {
  it("writes an audit row into the workspace's own trail for every mutation", async (ctx) => {
    if (!reachable) return ctx.skip();
    const rows = await staffAudit();
    // One per mutation the cases above made: 4 patches, 1 extend, 1 pause, 1 resume.
    expect(rows.length).toBeGreaterThanOrEqual(7);
    expect(rows.every((r) => r.label === "starfield staff")).toBe(true);
    const texts = rows.map((r) => r.text).join("\n");
    expect(texts).toContain("Support changed workspace overrides");
    expect(texts).toContain("Support paused runs for this workspace");
    expect(texts).toContain("Support resumed runs for this workspace");
    expect(texts).toContain("Support extended the trial by 30 days");
  });
});
