import { createHmac } from "node:crypto";
import { DbtProbe, GetStarted, GithubRepoPage, RunSpec } from "@starfield/contracts";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "../app";
import { getSystemDb, schema, withTenant } from "../db";
import { env } from "../env";
import { completeCheck, openCheck } from "../lib/checkRuns";
import { setGithubFetchForTests, signedState, verifyState } from "../lib/github";
import { launchForQueued } from "../scheduler";

/**
 * The GitHub App against TEST_DATABASE_URL (docs/GITHUB-APP.md). Every call to GitHub goes
 * through the library's one fetch seam, which is replaced here, so no test ever reaches the
 * network: the App JWT is signed with the throwaway key `test-setup.ts` makes, and the stub
 * answers as GitHub would. Rows are namespaced `gh-` / `github+` and removed in afterAll.
 */
const app = createApp();

function session() {
  // A browser's jar: one value per cookie name, replaced on every Set-Cookie and dropped when
  // the server clears it (an empty value), so a cleared state cookie does not shadow a new one.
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

const OWNER = "github+owner@acme.com";
const MEMBER = "github+member@acme.com";
const OTHER = "github+other@acme.com";
const SLUG = "gh-app";
const OTHER_SLUG = "gh-other";
const INSTALL = 4242;
const OTHER_INSTALL = 4243;
const CLONE_TOKEN = "ghs_installation_token_for_tests";
const ApiError = z.object({ message: z.string() });

let reachable = false;
let workspaceId = "";
let otherWorkspaceId = "";
const s = session();
const member = session();
const other = session();

// --- the GitHub stub -------------------------------------------------------

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Repositories the "selected" installation covers, as GitHub would list them. */
const REPOS = [
  {
    full_name: "acme/analytics-dbt",
    name: "analytics-dbt",
    default_branch: "main",
    private: true,
    pushed_at: "2026-09-01T10:00:00Z",
  },
  {
    full_name: "acme/smoke-dbt",
    name: "smoke-dbt",
    default_branch: "trunk",
    private: false,
    pushed_at: null,
  },
  {
    full_name: "satya1395/website",
    name: "website",
    default_branch: "main",
    private: false,
    pushed_at: null,
  },
];

const installation = {
  id: INSTALL,
  account: { login: "satya1395", type: "Organization" },
  repository_selection: "selected",
  suspended_at: null,
};

const DBT_PROJECT_YML = "name: 'acme_analytics'\nprofile: 'acme'\nversion: '1.0.0'\n";

/** Repositories the stub says exist; anything else is a 404, as an unreachable repository is. */
const reachableRepos = new Set(["acme/analytics-dbt", "acme/smoke-dbt"]);
/** Paths of `dbt_project.yml` files the stub serves, `<owner>/<repo>/<path>`. */
const dbtFiles = new Set(["acme/analytics-dbt/dbt/dbt_project.yml"]);
let calls: string[] = [];
/** Every check-run write, in order: the only thing starfield ever writes to GitHub. */
let checks: { method: string; path: string; body: Record<string, unknown> }[] = [];
/** Whether each opened check's run was already committed, seen from another connection. */
let committedFirst: boolean[] = [];

setGithubFetchForTests(async (input, init) => {
  const url = String(input);
  const path = url.replace("https://api.github.com", "");
  calls.push(path);
  if (url === "https://github.com/login/oauth/access_token") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { code?: string };
    return body.code === "good-code"
      ? json({ access_token: "user-token" })
      : json({ error: "bad_verification_code", error_description: "The code is incorrect" });
  }
  if (path.startsWith("/user/installations"))
    return json({
      total_count: userInstallations.length,
      installations: userInstallations.map((id) => ({ id, account: { login: "satya1395" } })),
    });
  if (/^\/repos\/[^/]+\/[^/]+\/check-runs/.test(path)) {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    checks.push({ method: init?.method ?? "GET", path, body });
    if (init?.method === "POST")
      committedFirst.push(
        (await getSystemDb().$count(schema.runs, eq(schema.runs.id, String(body.external_id)))) > 0,
      );
    return json({ id: 777 });
  }
  if (path.endsWith("/access_tokens"))
    return json({ token: CLONE_TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  if (path.startsWith("/app/installations/")) return json(installation);
  if (path.startsWith("/installation/repositories"))
    return json({ total_count: REPOS.length, repositories: REPOS });
  if (path.startsWith("/search/repositories")) return json({ total_count: 1, items: [REPOS[0]] });
  const contents = /^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+?)\?/.exec(path);
  if (contents) {
    const key = `${contents[1]}/${contents[2]}/${contents[3]}`;
    if (!dbtFiles.has(key)) return json({ message: "Not Found" }, 404);
    return json({ content: Buffer.from(DBT_PROJECT_YML).toString("base64"), encoding: "base64" });
  }
  const repo = /^\/repos\/([^/]+\/[^/?]+)/.exec(path);
  if (repo) {
    const found = REPOS.find((r) => r.full_name === repo[1]);
    if (!reachableRepos.has(repo[1] ?? "")) return json({ message: "Not Found" }, 404);
    return json(found ?? { full_name: repo[1], name: "x", default_branch: "main", private: true });
  }
  return json({ message: `unstubbed ${path}` }, 404);
});

const webhook = (event: string, body: unknown) => {
  const raw = JSON.stringify(body);
  return app.request("/api/webhooks/github", {
    method: "POST",
    body: raw,
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-hub-signature-256": `sha256=${createHmac("sha256", env.GITHUB_WEBHOOK_SECRET).update(raw).digest("hex")}`,
    },
  });
};

async function makeWorkspace(from: ReturnType<typeof session>, email: string, slug: string) {
  const created = await from.call("/api/workspaces", {
    method: "POST",
    body: JSON.stringify({ name: slug, slug, timezone: "UTC", joinPolicy: "invite" }),
  });
  if (created.status !== 201) throw new Error(`workspace ${slug} failed: ${created.status}`);
  const [ws] = await getSystemDb()
    .select({ id: schema.workspaces.id })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.slug, slug))
    .limit(1);
  // The plan meter is not what this file is about: give the workspace room for its projects.
  await getSystemDb()
    .update(schema.workspaces)
    .set({ plan: "team" })
    .where(eq(schema.workspaces.slug, slug));
  if (!ws) throw new Error(`workspace ${slug} missing after create by ${email}`);
  return ws.id;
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
  await db.delete(schema.workspaces).where(inArray(schema.workspaces.slug, [SLUG, OTHER_SLUG]));
  await db.delete(schema.users).where(inArray(schema.users.email, [OWNER, MEMBER, OTHER]));
  await db.insert(schema.users).values([
    { email: OWNER, name: "GitHub Owner" },
    { email: MEMBER, name: "GitHub Member" },
    { email: OTHER, name: "GitHub Other" },
  ]);
  await s.signIn(OWNER);
  await member.signIn(MEMBER);
  await other.signIn(OTHER);
  workspaceId = await makeWorkspace(s, OWNER, SLUG);
  otherWorkspaceId = await makeWorkspace(other, OTHER, OTHER_SLUG);
  const [memberUser] = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, MEMBER))
    .limit(1);
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId: memberUser?.id as string, role: "member" });
});

afterAll(async () => {
  if (!reachable) return;
  const db = getSystemDb();
  await db.delete(schema.workspaces).where(inArray(schema.workspaces.slug, [SLUG, OTHER_SLUG]));
  await db.delete(schema.users).where(inArray(schema.users.email, [OWNER, MEMBER, OTHER]));
});

/** Installations GitHub says the signed-in GitHub user can access. */
let userInstallations: number[] = [INSTALL];
const setupUrl = (state: string, id = INSTALL, code = "good-code") =>
  `/api/github/setup?installation_id=${id}&setup_action=install&code=${code}&state=${encodeURIComponent(state)}`;

describe("the signed state on the install link", () => {
  it("round-trips the workspace it was issued for", () => {
    const state = signedState("11111111-1111-1111-1111-111111111111");
    expect(verifyState(state)).toBe("11111111-1111-1111-1111-111111111111");
  });

  it("refuses an expired ticket", () => {
    const state = signedState("11111111-1111-1111-1111-111111111111", Date.now() - 11 * 60_000);
    expect(verifyState(state)).toBeNull();
  });

  it("refuses a tampered payload and a tampered signature", () => {
    const state = signedState("11111111-1111-1111-1111-111111111111");
    const [payload, mac] = state.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        workspaceId: "22222222-2222-2222-2222-222222222222",
        nonce: "x",
        exp: Date.now() + 60_000,
      }),
    ).toString("base64url");
    expect(verifyState(`${forged}.${mac}`)).toBeNull();
    expect(verifyState(`${payload}.${"a".repeat((mac ?? "").length)}`)).toBeNull();
    expect(verifyState(payload)).toBeNull();
    expect(verifyState(undefined)).toBeNull();
  });
});

describe("connecting an installation", () => {
  it("refuses a member who is not a workspace admin", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await member.call(setupUrl(signedState(workspaceId)));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=forbidden`,
    );
    const rows = await getSystemDb().select().from(schema.githubInstallations);
    expect(rows.filter((r) => r.workspaceId === workspaceId)).toEqual([]);
  });

  it("sends an expired ticket back to Get started without storing anything", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(setupUrl(signedState(workspaceId, Date.now() - 11 * 60_000)));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=expired`,
    );
  });

  it("writes the installation row and reports it on Get started", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(setupUrl(signedState(workspaceId)));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=connected`,
    );
    const [row] = await getSystemDb()
      .select()
      .from(schema.githubInstallations)
      .where(eq(schema.githubInstallations.installationId, INSTALL));
    expect(row?.workspaceId).toBe(workspaceId);
    expect(row?.accountLogin).toBe("satya1395");
    expect(row?.repositorySelection).toBe("selected");
    expect(row?.repositoryCount).toBe(REPOS.length);

    const g = GetStarted.parse(await (await s.call(`/api/workspaces/${SLUG}/get-started`)).json());
    expect(g.github.installed).toBe(true);
    expect(g.github.account).toBe("satya1395");
    expect(g.github.repositories).toBe(REPOS.length);
    expect(g.github.dbtRepositories).toBe(0);
    expect(g.github.installation?.installationId).toBe(INSTALL);
    expect(g.github.installUrl).toBe(`/api/github/install?workspace=${SLUG}`);
    expect(g.done).toBe(1);
  });

  it("re-links a disconnected project when the App is installed again", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    // As after an `installation deleted` webhook: the project lost its installation.
    await db
      .insert(schema.projects)
      .values({
        workspaceId,
        slug: "gh-relink",
        name: "gh-relink",
        repoFullName: "acme/smoke-dbt",
        ownerTeam: "data-team",
        installationId: null,
        githubDisconnectedAt: new Date(),
      })
      .onConflictDoNothing();
    await db
      .update(schema.projects)
      .set({ installationId: null, githubDisconnectedAt: new Date() })
      .where(eq(schema.projects.slug, "gh-relink"));
    const res = await s.call(setupUrl(signedState(workspaceId)));
    expect(res.status).toBe(302);
    const [p] = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.slug, "gh-relink"));
    expect(p?.installationId).toBe(INSTALL);
    expect(p?.githubDisconnectedAt).toBeNull();
  });

  it("refuses an installation the GitHub user cannot access, and a return without a code", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    await db
      .delete(schema.githubInstallations)
      .where(eq(schema.githubInstallations.installationId, OTHER_INSTALL));
    // A guessed id: the App knows the installation, the user does not belong to it.
    userInstallations = [INSTALL];
    let res = await s.call(setupUrl(signedState(workspaceId), OTHER_INSTALL));
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=unverified`,
    );
    // No code at all (the redirect did not come from GitHub's OAuth step).
    res = await s.call(setupUrl(signedState(workspaceId), OTHER_INSTALL, ""));
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=unverified`,
    );
    // A code GitHub rejects.
    res = await s.call(setupUrl(signedState(workspaceId), OTHER_INSTALL, "stale-code"));
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=unverified`,
    );
    const rows = await db
      .select()
      .from(schema.githubInstallations)
      .where(eq(schema.githubInstallations.installationId, OTHER_INSTALL));
    expect(rows).toHaveLength(0);
  });

  it("attaches nothing new on a stage without the App's OAuth client", async (ctx) => {
    if (!reachable) return ctx.skip();
    const clientId = env.GITHUB_APP_CLIENT_ID;
    env.GITHUB_APP_CLIENT_ID = "";
    try {
      userInstallations = [INSTALL, OTHER_INSTALL];
      const res = await s.call(setupUrl(signedState(workspaceId), OTHER_INSTALL));
      expect(res.headers.get("location")).toBe(
        `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=unverified`,
      );
      // The install could only end in that refusal, so it is not offered.
      expect((await s.call(`/api/github/install?workspace=${SLUG}`)).status).toBe(404);
      const g = GetStarted.parse(
        await (await s.call(`/api/workspaces/${SLUG}/get-started`)).json(),
      );
      expect(g.github.installUrl).toBeNull();
    } finally {
      env.GITHUB_APP_CLIENT_ID = clientId;
      userInstallations = [INSTALL];
    }
    const rows = await getSystemDb()
      .select()
      .from(schema.githubInstallations)
      .where(eq(schema.githubInstallations.installationId, OTHER_INSTALL));
    expect(rows).toHaveLength(0);
  });

  it("refuses a deactivated admin, who still has a role and a session", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    const mine = eq(schema.memberships.workspaceId, workspaceId);
    const [owner] = await db
      .select({ id: schema.memberships.id })
      .from(schema.memberships)
      .where(and(mine, eq(schema.memberships.role, "owner")));
    const set = (deprovisionedAt: Date | null) =>
      db
        .update(schema.memberships)
        .set({ deprovisionedAt })
        .where(eq(schema.memberships.id, owner?.id as string));
    await set(new Date());
    try {
      for (const path of [
        `/api/github/install?workspace=${SLUG}`,
        `/api/github/attach?workspace=${SLUG}`,
        `/api/github/manage?workspace=${SLUG}`,
        setupUrl(signedState(workspaceId)),
      ])
        expect((await s.call(path)).headers.get("location"), path).toBe(
          `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=forbidden`,
        );
    } finally {
      await set(null);
    }
  });

  it("disconnects the projects a replacement installation cannot reach", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    await db.insert(schema.projects).values([
      {
        workspaceId,
        slug: "gh-left-behind",
        name: "gh-left-behind",
        repoFullName: "acme/only-on-the-old-account",
        ownerTeam: "data-team",
        installationId: INSTALL,
      },
      // Never connected through the App: replacing an installation is not its business.
      {
        workspaceId,
        slug: "gh-unconnected",
        name: "gh-unconnected",
        repoFullName: "acme/unconnected",
        ownerTeam: "data-team",
      },
    ]);
    const project = async (slug: string) =>
      (await db.select().from(schema.projects).where(eq(schema.projects.slug, slug)))[0];
    userInstallations = [INSTALL, OTHER_INSTALL];
    const res = await s.call(setupUrl(signedState(workspaceId), OTHER_INSTALL));
    expect(res.headers.get("location")).toContain("github=connected");

    expect(await project("gh-left-behind")).toMatchObject({ installationId: null });
    expect((await project("gh-left-behind"))?.githubDisconnectedAt).not.toBeNull();
    expect(await project("gh-relink")).toMatchObject({
      installationId: OTHER_INSTALL,
      githubDisconnectedAt: null,
    });
    expect(await project("gh-unconnected")).toMatchObject({
      installationId: null,
      githubDisconnectedAt: null,
    });

    // Back to the first installation for the tests that follow.
    await s.call(setupUrl(signedState(workspaceId)));
    expect(await project("gh-relink")).toMatchObject({ installationId: INSTALL });
    await db
      .delete(schema.projects)
      .where(inArray(schema.projects.slug, ["gh-left-behind", "gh-unconnected"]));
    userInstallations = [INSTALL];
  });

  it("attaches the one unclaimed installation the user belongs to, from the attach link", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    await db
      .delete(schema.githubInstallations)
      .where(eq(schema.githubInstallations.installationId, OTHER_INSTALL));
    // The user belongs to two installations; INSTALL is already this workspace's, so exactly
    // one is unclaimed.
    userInstallations = [INSTALL, OTHER_INSTALL];
    const start = await s.call(`/api/github/attach?workspace=${SLUG}`);
    expect(start.status).toBe(302);
    expect(start.headers.get("location")).toContain("https://github.com/login/oauth/authorize?");
    const res = await s.call("/api/github/setup?code=good-code");
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=connected`,
    );
    const [row] = await db
      .select()
      .from(schema.githubInstallations)
      .where(eq(schema.githubInstallations.installationId, OTHER_INSTALL));
    expect(row?.workspaceId).toBe(workspaceId);
    // Clean up so the workspace keeps INSTALL as its installation for the tests that follow.
    await db
      .delete(schema.githubInstallations)
      .where(eq(schema.githubInstallations.installationId, OTHER_INSTALL));
    await s.call(setupUrl(signedState(workspaceId)));
    userInstallations = [INSTALL];
  });

  it("says so when the user has no unclaimed installation, or several", async (ctx) => {
    if (!reachable) return ctx.skip();
    userInstallations = [INSTALL];
    await s.call(`/api/github/attach?workspace=${SLUG}`);
    let res = await s.call("/api/github/setup?code=good-code");
    expect(res.headers.get("location")).toBe(`${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=none`);
    userInstallations = [INSTALL, 9001, 9002];
    await s.call(`/api/github/attach?workspace=${SLUG}`);
    res = await s.call("/api/github/setup?code=good-code");
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=several`,
    );
    userInstallations = [INSTALL];
  });

  it("starts the install with the state on GitHub's URL and in a cookie", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/github/install?workspace=${SLUG}`);
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location") ?? "");
    expect(to.origin + to.pathname).toBe(
      `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`,
    );
    const state = to.searchParams.get("state") ?? "";
    expect(verifyState(state)).toBe(workspaceId);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`starfield_gh_state=${state}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/api/github");
    expect(cookie).toContain("Max-Age=600");
  });

  it("refuses to start the install for a member who is not an admin", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await member.call(`/api/github/install?workspace=${SLUG}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=forbidden`,
    );
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("links the workspace from the cookie when GitHub comes back without a state", async (ctx) => {
    // The account already had the App: GitHub went through its configure page and returned
    // with installation_id only. The cookie set by /api/github/install carries
    // the state; the callback clears it afterwards.
    if (!reachable) return ctx.skip();
    const start = await s.call(`/api/github/install?workspace=${SLUG}`);
    expect(start.status).toBe(302);
    const res = await s.call(
      `/api/github/setup?installation_id=${INSTALL}&setup_action=update&code=good-code`,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${SLUG}/get-started?github=connected`,
    );
    expect(res.headers.get("set-cookie")).toContain("starfield_gh_state=;");
    const [row] = await getSystemDb()
      .select()
      .from(schema.githubInstallations)
      .where(eq(schema.githubInstallations.installationId, INSTALL));
    expect(row?.workspaceId).toBe(workspaceId);
  });

  it("sends the browser home when neither a state nor a cookie names a workspace", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/github/setup?installation_id=${INSTALL}&setup_action=update`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${env.WEB_ORIGIN}/`);
  });

  it("refuses a second workspace claiming the same installation", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await other.call(setupUrl(signedState(otherWorkspaceId)));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `${env.WEB_ORIGIN}/w/${OTHER_SLUG}/get-started?github=taken`,
    );
    const rows = await getSystemDb()
      .select()
      .from(schema.githubInstallations)
      .where(eq(schema.githubInstallations.workspaceId, otherWorkspaceId));
    expect(rows).toEqual([]);
  });
});

describe("the wizard's live search and probe", () => {
  it("filters a selected installation's repositories by name", async (ctx) => {
    if (!reachable) return ctx.skip();
    calls = [];
    const res = await s.call(`/api/workspaces/${SLUG}/github/repositories?q=analytics`);
    expect(res.status).toBe(200);
    const page = GithubRepoPage.parse(await res.json());
    expect(page.repos.map((r) => r.fullName)).toEqual(["acme/analytics-dbt"]);
    expect(page.repos[0]?.private).toBe(true);
    expect(calls.some((c) => c.startsWith("/installation/repositories"))).toBe(true);
    expect(calls.some((c) => c.startsWith("/search/repositories"))).toBe(false);
  });

  it("uses GitHub's search for an installation on all repositories", async (ctx) => {
    if (!reachable) return ctx.skip();
    await getSystemDb()
      .update(schema.githubInstallations)
      .set({ repositorySelection: "all" })
      .where(eq(schema.githubInstallations.installationId, INSTALL));
    calls = [];
    const res = await s.call(`/api/workspaces/${SLUG}/github/repositories?q=analytics`);
    expect(res.status).toBe(200);
    const search = calls.find((c) => c.startsWith("/search/repositories"));
    expect(search).toContain("org%3Asatya1395");
    expect(search).toContain("in%3Aname");
    await getSystemDb()
      .update(schema.githubInstallations)
      .set({ repositorySelection: "selected" })
      .where(eq(schema.githubInstallations.installationId, INSTALL));
  });

  it("refuses a repository list to a member who is not an admin", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await member.call(`/api/workspaces/${SLUG}/github/repositories`);
    expect(res.status).toBe(403);
  });

  it("finds dbt/dbt_project.yml after the root misses, and reads its name and profile", async (ctx) => {
    if (!reachable) return ctx.skip();
    calls = [];
    const res = await s.call(
      `/api/workspaces/${SLUG}/github/repositories/acme/analytics-dbt/dbt-project`,
    );
    expect(res.status).toBe(200);
    const probe = DbtProbe.parse(await res.json());
    expect(probe.found).toBe(true);
    expect(probe.subdirectory).toBe("/dbt/");
    // The branch was not given, so the repository's default branch was used.
    expect(probe.branch).toBe("main");
    expect(probe.name).toBe("acme_analytics");
    expect(probe.profile).toBe("acme");
    expect(calls.filter((c) => c.includes("contents/dbt_project.yml")).length).toBe(1);
  });

  it("says so when there is no dbt_project.yml anywhere", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(
      `/api/workspaces/${SLUG}/github/repositories/acme/smoke-dbt/dbt-project?branch=trunk`,
    );
    const probe = DbtProbe.parse(await res.json());
    expect(probe.found).toBe(false);
    expect(probe.message).toMatch(/No dbt_project.yml/);
  });
});

describe("creating a project from an installation", () => {
  const newProject = (name: string, repo: string, installationId: number | null) => ({
    name,
    repo,
    branch: "main",
    subdirectory: "/dbt/",
    installationId,
    ownerTeamId: "data-team",
    environments: [
      {
        name: "Prod",
        kind: "production" as const,
        connectionId: "gh-duck",
        schema: "analytics",
        threads: 4,
      },
    ],
    job: null,
    runNow: false,
    docs: false,
  });

  it("refuses a repository the installation cannot reach", async (ctx) => {
    if (!reachable) return ctx.skip();
    // A project needs an environment, and an environment a connection; nothing here tests those.
    await getSystemDb()
      .insert(schema.connections)
      .values({
        workspaceId,
        slug: "gh-duck",
        name: "gh-duck",
        type: "DuckDB",
        account: "local file",
        authMethod: "None",
        secretArn: "local://duckdb",
        details: { type: "DuckDB", database: "" },
      })
      .onConflictDoNothing();
    const res = await s.call(`/api/workspaces/${SLUG}/projects`, {
      method: "POST",
      body: JSON.stringify(newProject("gh-missing", "satya1395/not-in-installation", INSTALL)),
    });
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).message).toMatch(
      /not reachable through the installation/,
    );
  });

  it("refuses an installation that belongs to another workspace", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/workspaces/${SLUG}/projects`, {
      method: "POST",
      body: JSON.stringify(newProject("gh-wrong", "acme/analytics-dbt", OTHER_INSTALL)),
    });
    expect(res.status).toBe(400);
    expect(ApiError.parse(await res.json()).message).toMatch(/not connected to this workspace/);
  });

  it("stores the installation on a project whose repository is reachable", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await s.call(`/api/workspaces/${SLUG}/projects`, {
      method: "POST",
      body: JSON.stringify(newProject("gh-analytics", "acme/analytics-dbt", INSTALL)),
    });
    expect(res.status).toBe(201);
    const [p] = await getSystemDb()
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.slug, "gh-analytics"));
    expect(p?.installationId).toBe(INSTALL);
    expect(p?.modelsCount).toBe(0);
    expect(p?.githubDisconnectedAt).toBeNull();
  });
});

describe("installation webhooks", () => {
  it("ignores an installation that belongs to no workspace", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await webhook("installation", {
      action: "suspend",
      installation: { id: 999_999 },
    });
    expect(await res.json()).toEqual({ ok: true, ignored: "installation" });
  });

  it("marks a project disconnected when its repository leaves the installation", async (ctx) => {
    if (!reachable) return ctx.skip();
    const res = await webhook("installation_repositories", {
      action: "removed",
      installation: { id: INSTALL },
      repositories_removed: [{ full_name: "acme/analytics-dbt" }],
    });
    expect(res.status).toBe(200);
    const [p] = await getSystemDb()
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.slug, "gh-analytics"));
    expect(p?.githubDisconnectedAt).not.toBeNull();

    // Putting it back clears the mark.
    await webhook("installation_repositories", {
      action: "added",
      installation: { id: INSTALL },
      repositories_added: [{ full_name: "acme/analytics-dbt" }],
    });
    const [back] = await getSystemDb()
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.slug, "gh-analytics"));
    expect(back?.githubDisconnectedAt).toBeNull();
  });

  it("suspends and unsuspends the installation", async (ctx) => {
    if (!reachable) return ctx.skip();
    await webhook("installation", { action: "suspend", installation: { id: INSTALL } });
    const g = GetStarted.parse(await (await s.call(`/api/workspaces/${SLUG}/get-started`)).json());
    expect(g.github.installed).toBe(false);
    expect(g.github.installation?.suspended).toBe(true);
    const refused = await s.call(`/api/workspaces/${SLUG}/github/repositories`);
    expect(refused.status).toBe(409);
    await webhook("installation", { action: "unsuspend", installation: { id: INSTALL } });
    const back = GetStarted.parse(
      await (await s.call(`/api/workspaces/${SLUG}/get-started`)).json(),
    );
    expect(back.github.installed).toBe(true);
  });
});

describe("check runs on pull requests", () => {
  const HEAD = "0123456789abcdef0123456789abcdef01234567";
  const pullRequest = (
    action: string,
    from: { full_name: string } | null = { full_name: "acme/analytics-dbt" },
    sha = HEAD,
  ) =>
    webhook("pull_request", {
      action,
      number: 12,
      installation: { id: INSTALL },
      repository: { full_name: "acme/analytics-dbt" },
      pull_request: {
        title: "Add customer churn model",
        head: { ref: "feat/churn", sha, repo: from },
        base: { ref: "main" },
      },
    });

  async function runnerCall(spec: RunSpec, path: string, body: unknown) {
    return app.request(`/api/runner/runs/${spec.runId}/${path}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        authorization: `Bearer ${spec.runToken}`,
        "content-type": "application/json",
        "x-runner-protocol": "3",
      },
    });
  }

  it("opens a check when the pull request queues a run, and completes it at finish", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    const [project] = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.slug, "gh-analytics"));
    const [environment] = await db
      .select()
      .from(schema.environments)
      .where(eq(schema.environments.projectId, project?.id as string))
      .limit(1);
    if (!project || !environment) throw new Error("gh-analytics is missing its environment");
    await db
      .insert(schema.jobs)
      .values({
        workspaceId,
        projectId: project.id,
        environmentId: environment.id,
        slug: "ci",
        name: "ci",
        commands: ["dbt build"],
        trigger: "pr",
      })
      .onConflictDoNothing();
    checks = [];
    committedFirst = [];

    const res = await pullRequest("opened");
    expect(res.status).toBe(202);
    // GitHub cannot take a check back, so it is posted only for a run that is really there.
    expect(committedFirst).toEqual([true]);
    const [repo] = await db
      .select({ deliveries: schema.repositories.deliveries })
      .from(schema.repositories)
      .where(eq(schema.repositories.projectId, project.id));
    expect(repo?.deliveries[0]).toMatchObject({ event: "pull_request", code: 202 });
    const at = new Date(repo?.deliveries[0]?.at ?? "").getTime();
    expect(Math.abs(Date.now() - at)).toBeLessThan(60_000);
    const { runs } = (await res.json()) as { runs: number[] };
    expect(runs).toHaveLength(1);
    const [run] = await db
      .select()
      .from(schema.runs)
      .where(and(eq(schema.runs.projectId, project.id), eq(schema.runs.number, runs[0] as number)));
    expect(run?.kind).toBe("ci");
    expect(run?.checkRunId).toBe(777);
    expect(run?.checkHeadSha).toBe(HEAD);
    // The full SHA is stored: the runner fetches it by name and git refuses an abbreviation.
    expect(run?.gitSha).toBe(HEAD);
    expect(checks).toHaveLength(1);
    expect(checks[0]?.method).toBe("POST");
    expect(checks[0]?.path).toBe("/repos/acme/analytics-dbt/check-runs");
    expect(checks[0]?.body).toMatchObject({
      name: "starfield / gh-analytics",
      head_sha: HEAD,
      status: "queued",
      external_id: run?.id,
      details_url: `${env.WEB_ORIGIN}/w/${SLUG}/p/gh-analytics/runs/${run?.number}`,
    });

    // The claim moves it to in_progress.
    const spec = await claimRun(run?.id as string);
    expect(spec).not.toBeNull();
    expect(spec?.repo.sha).toBe(HEAD);
    expect(checks.at(-1)).toMatchObject({
      method: "PATCH",
      path: "/repos/acme/analytics-dbt/check-runs/777",
      body: { status: "in_progress" },
    });

    // Finish completes it; a warning is neutral, and the summary links the run.
    const fin = await runnerCall(spec as RunSpec, "finish", {
      status: "warning",
      summary: "5 models · 16 tests · 2 warnings",
    });
    expect(fin.status).toBe(200);
    const last = checks.at(-1);
    expect(last?.method).toBe("PATCH");
    expect(last?.body).toMatchObject({ status: "completed", conclusion: "neutral" });
    const output = last?.body.output as { title: string; summary: string };
    expect(output.title).toBe("Passed with warnings");
    expect(output.summary).toContain("5 models · 16 tests · 2 warnings");
    expect(output.summary).toContain(`/runs/${run?.number}`);
  });

  it("builds one push of a pull request at a time", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    const push = async (digit: string) => {
      const res = await pullRequest("synchronize", undefined, digit.repeat(40));
      const { runs } = (await res.json()) as { runs: number[] };
      const [run] = await db
        .select()
        .from(schema.runs)
        .where(
          and(eq(schema.runs.workspaceId, workspaceId), eq(schema.runs.number, runs[0] as number)),
        );
      return run as typeof schema.runs.$inferSelect;
    };
    const status = async (id: string) =>
      (await db.select().from(schema.runs).where(eq(schema.runs.id, id)))[0]?.status;
    const first = await push("a");
    const second = await push("b");

    // Two runners asking at once, then a third: only the first push is handed out.
    const asked = await Promise.all([claimRun(first.id), claimRun(second.id)]);
    expect(asked[1]).toBeNull();
    expect(await claimRun(second.id)).toBeNull();
    expect(await status(first.id)).toBe("running");
    expect(await status(second.id)).toBe("queued");

    // The sweep neither launches for the one that waits nor gives up on it.
    const later = new Date(Date.now() + 60 * 60_000);
    await db
      .update(schema.runs)
      .set({ launchAttempts: 3, lastLaunchedAt: new Date(0) })
      .where(eq(schema.runs.id, second.id));
    await launchForQueued(later, async () => 0, "ecs");
    expect(await status(second.id)).toBe("queued");

    await db.update(schema.runs).set({ status: "failed" }).where(eq(schema.runs.id, first.id));
    const spec = await claimRun(second.id);
    expect(spec?.repo.sha).toBe("b".repeat(40));
    await runnerCall(spec as RunSpec, "finish", { status: "succeeded", summary: "done" });
  });

  it("catches the check up when the run ended before the check was open", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    const [run] = await db
      .select()
      .from(schema.runs)
      .where(and(eq(schema.runs.workspaceId, workspaceId), eq(schema.runs.kind, "ci")))
      .limit(1);
    if (!run) throw new Error("no ci run to use");
    await db
      .update(schema.runs)
      .set({ status: "succeeded", checkRunId: null, startedAt: new Date() })
      .where(eq(schema.runs.id, run.id));
    checks = [];
    await withTenant(workspaceId, () => openCheck({ ...run, checkRunId: null }, HEAD));
    expect(checks.map((c) => c.body.status)).toEqual(["queued", "completed"]);
    expect(checks[1]?.body.conclusion).toBe("success");
    // And the other way round: a run read before its check was open still finds it.
    checks = [];
    await withTenant(workspaceId, () => completeCheck({ ...run, checkRunId: null }, "failed", ""));
    expect(checks[0]?.path).toBe("/repos/acme/analytics-dbt/check-runs/777");
  });

  it("never builds a pull request from a fork", async (ctx) => {
    if (!reachable) return ctx.skip();
    const count = () => getSystemDb().$count(schema.runs, eq(schema.runs.workspaceId, workspaceId));
    const before = await count();
    checks = [];
    // The last one is a fork that was deleted while its pull request stayed open.
    for (const from of [{ full_name: "stranger/analytics-dbt" }, null]) {
      const res = await pullRequest("opened", from);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, ignored: "fork" });
    }
    expect(await count()).toBe(before);
    expect(checks).toEqual([]);
  });

  it("queues a merge run with a check when the production branch is pushed", async (ctx) => {
    if (!reachable) return ctx.skip();
    const MERGED = "89abcdef0123456789abcdef0123456789abcdef";
    const db = getSystemDb();
    const [project] = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.slug, "gh-analytics"));
    const [environment] = await db
      .select()
      .from(schema.environments)
      .where(eq(schema.environments.projectId, project?.id as string))
      .limit(1);
    if (!project || !environment) throw new Error("gh-analytics is missing its environment");
    await db
      .insert(schema.jobs)
      .values({
        workspaceId,
        projectId: project.id,
        environmentId: environment.id,
        slug: "deploy",
        name: "deploy",
        commands: ["dbt build"],
        trigger: "merge",
      })
      .onConflictDoNothing();
    checks = [];
    const push = (ref: string, over: Record<string, unknown> = {}) =>
      webhook("push", {
        ref,
        after: MERGED,
        installation: { id: INSTALL },
        repository: { full_name: "acme/analytics-dbt" },
        head_commit: {
          message: "Merge pull request #12 from feat/churn\n\nAdd customer churn model",
        },
        ...over,
      });

    // Another branch, a tag and a deleted branch do nothing.
    expect(await (await push("refs/heads/feat/churn")).json()).toEqual({ ok: true, runs: [] });
    expect(await (await push("refs/tags/v1")).json()).toEqual({ ok: true, ignored: "ref" });
    expect(await (await push("refs/heads/main", { deleted: true })).json()).toEqual({
      ok: true,
      ignored: "ref",
    });
    expect(checks).toEqual([]);

    const res = await push("refs/heads/main");
    expect(res.status).toBe(202);
    const { runs } = (await res.json()) as { runs: number[] };
    expect(runs).toHaveLength(1);
    const [run] = await db
      .select()
      .from(schema.runs)
      .where(and(eq(schema.runs.projectId, project.id), eq(schema.runs.number, runs[0] as number)));
    expect(run?.kind).toBe("merge");
    expect(run?.gitSha).toBe(MERGED);
    expect(run?.gitMessage).toBe("Merge pull request #12 from feat/churn");
    expect(run?.trigger).toBe(`Merge to main · ${MERGED.slice(0, 7)}`);
    expect(run?.triggeredByLabel).toBe("GitHub");
    expect(run?.checkHeadSha).toBe(MERGED);
    expect(checks[0]?.body).toMatchObject({ head_sha: MERGED, status: "queued" });
    // The runner fetches the merge commit itself, not the branch head.
    const spec = await claimRun(run?.id as string);
    expect(spec?.repo.sha).toBe(MERGED);
  });

  it("ignores a pull request whose installation belongs to no workspace", async (ctx) => {
    if (!reachable) return ctx.skip();
    checks = [];
    const res = await webhook("pull_request", {
      action: "opened",
      number: 13,
      installation: { id: 999_999 },
      repository: { full_name: "acme/analytics-dbt" },
      pull_request: { title: "x", head: { ref: "y", sha: HEAD }, base: { ref: "main" } },
    });
    expect(await res.json()).toEqual({ ok: true, ignored: "installation" });
    expect(checks).toEqual([]);
  });

  /** Claims until this run's spec comes back (other queued runs may be ahead of it). */
  async function claimRun(runId: string) {
    for (let i = 0; i < 6; i++) {
      const res = await app.request("/api/runner/claim", {
        method: "POST",
        body: JSON.stringify({ runnerId: "gh-checks", adapters: ["duckdb"] }),
        headers: {
          authorization: `Bearer ${env.RUNNER_TOKEN}`,
          "content-type": "application/json",
          "x-runner-protocol": "3",
        },
      });
      if (res.status === 204) return null;
      const spec = RunSpec.parse(await res.json());
      if (spec.runId === runId) return spec;
    }
    return null;
  }
});

describe("the per-run clone token", () => {
  /** A DuckDB environment and a queued run for `slug`, built on the owner pool. */
  async function queueRun(projectSlug: string) {
    const db = getSystemDb();
    const [project] = await db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.slug, projectSlug));
    if (!project) throw new Error(`project ${projectSlug} missing`);
    const [existing] = await db
      .select()
      .from(schema.environments)
      .where(eq(schema.environments.projectId, project.id))
      .limit(1);
    const [cn] = existing
      ? []
      : await db
          .insert(schema.connections)
          .values({
            workspaceId,
            slug: `duck-${projectSlug}`,
            name: `duck-${projectSlug}`,
            type: "DuckDB",
            account: "local file",
            authMethod: "None",
            secretArn: "local://duckdb",
            details: { type: "DuckDB", database: "" },
          })
          .returning();
    const environment =
      existing ??
      (
        await db
          .insert(schema.environments)
          .values({
            workspaceId,
            projectId: project.id,
            slug: "prod",
            name: "Prod",
            kind: "production",
            connectionId: cn?.id as string,
            schema: "analytics",
          })
          .returning()
      )[0];
    const [run] = await db
      .insert(schema.runs)
      .values({
        workspaceId,
        projectId: project.id,
        number: 1,
        jobName: "build",
        environmentId: environment?.id as string,
        trigger: "test",
        commands: ["dbt run"],
      })
      .returning();
    return run?.id as string;
  }

  /** Claims until this run's spec comes back (other queued runs may be ahead of it). */
  async function claim(runId: string) {
    for (let i = 0; i < 5; i++) {
      const res = await app.request("/api/runner/claim", {
        method: "POST",
        body: JSON.stringify({ runnerId: "gh-test", adapters: ["duckdb"] }),
        headers: {
          authorization: `Bearer ${env.RUNNER_TOKEN}`,
          "content-type": "application/json",
          "x-runner-protocol": "3",
        },
      });
      if (res.status === 204) return null;
      const spec = RunSpec.parse(await res.json());
      if (spec.runId === runId) return spec;
    }
    return null;
  }

  it("puts a token in the spec for an installation project, and null for one without", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    const [plain] = await db
      .insert(schema.projects)
      .values({
        workspaceId,
        slug: "gh-local",
        name: "gh-local",
        repoFullName: "acme/local-checkout",
        ownerTeam: "data-team",
      })
      .returning();
    expect(plain?.installationId).toBeNull();

    const withInstallation = await claim(await queueRun("gh-analytics"));
    expect(withInstallation?.repo.token).toBe(CLONE_TOKEN);
    const withoutInstallation = await claim(await queueRun("gh-local"));
    expect(withoutInstallation?.repo.token).toBeNull();
  });

  it("fails a run whose repository left the installation", async (ctx) => {
    if (!reachable) return ctx.skip();
    const db = getSystemDb();
    await db.insert(schema.projects).values({
      workspaceId,
      slug: "gh-removed",
      name: "gh-removed",
      repoFullName: "acme/analytics-dbt",
      ownerTeam: "data-team",
      installationId: INSTALL,
      githubDisconnectedAt: new Date(),
    });
    const runId = await queueRun("gh-removed");
    await claim(runId);
    const [run] = await db.select().from(schema.runs).where(eq(schema.runs.id, runId));
    expect(run?.status).toBe("failed");
    expect(run?.result).toMatch(/was removed from the GitHub installation/);
    // The failed run schedules an alert evaluation on the next tick; the global afterEach in
    // test-setup.ts drains it before the workspace is deleted in afterAll.
  });
});
