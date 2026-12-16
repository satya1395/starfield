import { DbtProbe, GithubRepoPage } from "@starfield/contracts";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { getDb, getSystemDb, schema, withTenant } from "../db";
import { env, isProd } from "../env";
import {
  type AppContext,
  requireUser,
  requireWorkspace,
  requireWorkspaceAdmin,
} from "../lib/context";
import {
  authorizeUrl,
  countRepositories,
  defaultBranch,
  exchangeUserCode,
  getInstallation,
  installationToken,
  installUrl,
  probeDbtProject,
  repositoryReachable,
  searchRepositories,
  signedState,
  userInstallations,
  verifyState,
} from "../lib/github";
import { notFound } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";

type Vars = AppContext["var"];
type InstallationRow = typeof schema.githubInstallations.$inferSelect;

const admin = [requireUser, requireWorkspace, requireWorkspaceAdmin] as const;

/**
 * Whether a membership may connect GitHub. The routes that talk to GitHub name their workspace in
 * the query or the state, so `requireWorkspace` never sees them and its checks are repeated here: a
 * deactivated admin keeps their role and their session.
 */
const mayConnect = (m: typeof schema.memberships.$inferSelect) =>
  !m.deprovisionedAt && (m.role === "owner" || m.role === "admin");

/** The workspace named by an unverified state, used only to send the browser somewhere useful. */
function unverifiedWorkspaceId(state: string | undefined): string | null {
  if (!state) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(state.slice(0, state.lastIndexOf(".")), "base64url").toString("utf8"),
    ) as { workspaceId?: unknown };
    return typeof payload.workspaceId === "string" ? payload.workspaceId : null;
  } catch {
    return null;
  }
}

/** This workspace's installation, or the refusal the wizard shows instead of a repository list. */
async function installationOf(workspaceId: string): Promise<InstallationRow> {
  const [row] = await getDb()
    .select()
    .from(schema.githubInstallations)
    .where(eq(schema.githubInstallations.workspaceId, workspaceId))
    .limit(1);
  if (!row) throw notFound("Connect GitHub first");
  if (row.suspendedAt)
    throw new HTTPException(409, {
      message: `The GitHub App is suspended on ${row.accountLogin}. Restore it from that organization's settings.`,
    });
  return row;
}

/**
 * The signed state travels twice: on GitHub's URL, and in this cookie. GitHub keeps the query
 * form only for a fresh install; for an account that already has the App it goes to its
 * configure page and returns (after Save, with "Redirect on update" on) with `installation_id`
 * alone. Scoped to this route prefix, ten minutes, never readable by scripts.
 */
const STATE_COOKIE = "starfield_gh_state";
const STATE_COOKIE_PATH = "/api/github";
const STATE_COOKIE_MAX_AGE_S = 10 * 60;

/**
 * The two ways into GitHub from Get started share everything but the destination: name the
 * workspace by slug, check the caller administers it, put the signed state in a cookie as well
 * as on GitHub's URL, and go.
 */
async function startFlow(c: Context<{ Variables: Vars }>, flow: "install" | "attach" | "manage") {
  const user = c.get("user");
  const slug = c.req.query("workspace") ?? "";
  const db = getSystemDb();
  const [ws] = slug
    ? await db
        .select({ workspace: schema.workspaces, membership: schema.memberships })
        .from(schema.workspaces)
        .innerJoin(
          schema.memberships,
          and(
            eq(schema.memberships.workspaceId, schema.workspaces.id),
            eq(schema.memberships.userId, user.id),
          ),
        )
        .where(eq(schema.workspaces.slug, slug))
        .limit(1)
    : [];
  if (!ws) throw notFound("Workspace not found");
  if (!mayConnect(ws.membership))
    return c.redirect(`${env.WEB_ORIGIN}/w/${ws.workspace.slug}/get-started?github=forbidden`, 302);
  let target: string;
  let state: string;
  if (flow === "manage") {
    // GitHub's configure page for this workspace's installation; the state travels only in the
    // cookie because that page keeps no query string.
    const [inst] = await withTenant(ws.workspace.id, () =>
      getDb()
        .select({
          installationId: schema.githubInstallations.installationId,
          accountLogin: schema.githubInstallations.accountLogin,
          accountType: schema.githubInstallations.accountType,
        })
        .from(schema.githubInstallations)
        .where(eq(schema.githubInstallations.workspaceId, ws.workspace.id))
        .limit(1),
    );
    if (!inst) return c.redirect(`${env.WEB_ORIGIN}/w/${ws.workspace.slug}/get-started`, 302);
    target =
      inst.accountType === "User"
        ? `https://github.com/settings/installations/${inst.installationId}`
        : `https://github.com/organizations/${inst.accountLogin}/settings/installations/${inst.installationId}`;
    state = signedState(ws.workspace.id);
  } else {
    const url = flow === "attach" ? authorizeUrl(ws.workspace.id) : installUrl(ws.workspace.id);
    if (!url) throw notFound("No GitHub App is configured for this stage");
    target = url;
    state = new URL(url).searchParams.get("state") ?? "";
  }
  setCookie(c, STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "Lax",
    secure: isProd,
    path: STATE_COOKIE_PATH,
    maxAge: STATE_COOKIE_MAX_AGE_S,
  });
  return c.redirect(target, 302);
}

export const githubRoutes = newRouter<Vars>()
  /**
   * Where the Install button goes. Names the workspace by slug, checks the caller administers
   * it, then sends the browser to GitHub with the signed state on the URL and in the cookie.
   */
  .openapi(
    defineRoute("get", "/api/github/install", {
      tags: ["github"],
      summary: "Start the GitHub App install flow",
      guard: requireUser,
      responseDescription: "Redirects to GitHub's install page",
    }),
    (c) => startFlow(c, "install"),
  )
  /** "Manage repository access": the configure page, with the state in the cookie. */
  .openapi(
    defineRoute("get", "/api/github/manage", {
      tags: ["github"],
      summary: "Go to GitHub's manage-repository-access page for this workspace's installation",
      guard: requireUser,
      responseDescription: "Redirects to GitHub's configure page",
    }),
    (c) => startFlow(c, "manage"),
  )
  /**
   * "Already installed it on GitHub? Attach that installation": the same signed state and
   * cookie, but the browser goes to GitHub's authorize page instead of the install page, and
   * comes back with a code and no installation id.
   */
  .openapi(
    defineRoute("get", "/api/github/attach", {
      tags: ["github"],
      summary: "Start the flow to attach an existing GitHub App installation",
      guard: requireUser,
      responseDescription: "Redirects to GitHub's authorize page",
    }),
    (c) => startFlow(c, "attach"),
  )
  /**
   * GitHub's post-install redirect. The signed `state` on the install link is the only place the
   * workspace is named (docs/GITHUB-APP.md); everything else on this request comes from the
   * browser. The caller must still be an admin of that workspace, and an installation that
   * already belongs to another workspace is refused — one installation, one workspace, ever.
   */
  .openapi(
    defineRoute("get", "/api/github/setup", {
      tags: ["github"],
      summary: "GitHub's post-install/post-authorize redirect target",
      guard: requireUser,
      responseDescription: "Redirects back to the workspace's Get started screen",
    }),
    async (c) => {
      const user = c.get("user");
      // Query first (a fresh install), else the cookie set by /api/github/install (the account
      // already had the App and GitHub came back through its configure page without `state`).
      const state = c.req.query("state") || getCookie(c, STATE_COOKIE) || undefined;
      deleteCookie(c, STATE_COOKIE, { path: STATE_COOKIE_PATH });
      const verified = verifyState(state);
      // The owner pool: the tenant is not known until the state names it (docs/SECURITY.md §4).
      const db = getSystemDb();
      const named = verified ?? unverifiedWorkspaceId(state);
      const [ws] = named
        ? await db
            .select({ workspace: schema.workspaces, membership: schema.memberships })
            .from(schema.workspaces)
            .innerJoin(
              schema.memberships,
              and(
                eq(schema.memberships.workspaceId, schema.workspaces.id),
                eq(schema.memberships.userId, user.id),
              ),
            )
            .where(eq(schema.workspaces.id, named))
            .limit(1)
        : [];
      const back = (outcome: string) =>
        ws
          ? `${env.WEB_ORIGIN}/w/${ws.workspace.slug}/get-started?github=${outcome}`
          : `${env.WEB_ORIGIN}/`;
      if (!verified || !ws) return c.redirect(back("expired"), 302);
      if (!mayConnect(ws.membership)) return c.redirect(back("forbidden"), 302);

      const code = c.req.query("code");
      // The person, not only the installation: with "Request user authorization during
      // installation" on, GitHub adds a one-time `code` to the redirect. It buys a user token for
      // one question — which installations does this user belong to? — and is then dropped.
      // Without that answer an admin of any workspace could claim any unclaimed installation.
      // A stage without the App's OAuth client cannot ask, so it cannot attach anything new.
      const mine = code
        ? await exchangeUserCode(code)
            .then((token) => userInstallations(token))
            .catch(() => null)
        : null;
      let installationId = Number(c.req.query("installation_id"));
      if (!Number.isInteger(installationId) || installationId <= 0) {
        // No id: the "Attach that installation" flow. The one unclaimed installation the user
        // belongs to is the answer; none or several is a message, never a guess.
        if (!mine) return c.redirect(back("expired"), 302);
        const claimed = new Set(
          (
            await db
              .select({ id: schema.githubInstallations.installationId })
              .from(schema.githubInstallations)
          ).map((r) => r.id),
        );
        const free = mine.filter((i) => !claimed.has(i.id));
        if (free.length !== 1) {
          console.warn(
            `[github] attach: workspace ${ws.workspace.slug} user ${user.id} has ${free.length} unclaimed installations`,
          );
          return c.redirect(back(free.length === 0 ? "none" : "several"), 302);
        }
        installationId = (free[0] as { id: number }).id;
      }
      const [claimed] = await db
        .select({ workspaceId: schema.githubInstallations.workspaceId })
        .from(schema.githubInstallations)
        .where(eq(schema.githubInstallations.installationId, installationId))
        .limit(1);
      if (claimed && claimed.workspaceId !== ws.workspace.id) return c.redirect(back("taken"), 302);
      // The person check guards a new attach. An update to an installation this workspace already
      // owns ("Redirect on update" after Save on GitHub's configure page) arrives without a code —
      // GitHub only adds one on install — and needs no proof: the workspace proved itself when it
      // attached.
      const alreadyOurs = claimed?.workspaceId === ws.workspace.id;
      if (!alreadyOurs && !mine?.some((i) => i.id === installationId)) {
        console.warn(
          `[github] setup refused: workspace ${ws.workspace.slug} user ${user.id} installation ${installationId} ${code ? "not accessible to the user" : "no code on the redirect"}`,
        );
        return c.redirect(back("unverified"), 302);
      }
      // An installation is attached on the App's word, never on the redirect's.
      const info = await getInstallation(installationId);
      const count = await countRepositories(await installationToken(installationId));

      await withTenant(ws.workspace.id, async () => {
        const tenant = getDb();
        // One installation per workspace: a re-install through a different account replaces it.
        await tenant
          .delete(schema.githubInstallations)
          .where(
            and(
              eq(schema.githubInstallations.workspaceId, ws.workspace.id),
              ne(schema.githubInstallations.installationId, installationId),
            ),
          );
        await tenant
          .insert(schema.githubInstallations)
          .values({
            installationId,
            workspaceId: ws.workspace.id,
            accountLogin: info.accountLogin,
            accountType: info.accountType,
            repositorySelection: info.repositorySelection,
            repositoryCount: count,
            suspendedAt: info.suspendedAt,
            connectedBy: user.id,
          })
          .onConflictDoUpdate({
            target: schema.githubInstallations.installationId,
            set: {
              accountLogin: info.accountLogin,
              accountType: info.accountType,
              repositorySelection: info.repositorySelection,
              repositoryCount: count,
              suspendedAt: info.suspendedAt,
              updatedAt: new Date(),
            },
          });
        // Projects on the installation this one replaces let go of it first, as when GitHub says it
        // was deleted: the workspace no longer owns it, and a run would still mint clone tokens
        // from the id. The ones the new installation reaches are linked again below.
        await tenant
          .update(schema.projects)
          .set({ installationId: null, githubDisconnectedAt: new Date() })
          .where(
            and(
              eq(schema.projects.workspaceId, ws.workspace.id),
              ne(schema.projects.installationId, installationId),
            ),
          );
        // A reinstall (the App removed and installed again, or moved to another account) must
        // bring the workspace's projects back with it: every project not on this installation
        // whose repository the new installation can reach is re-linked and un-disconnected.
        const token = await installationToken(installationId);
        const stale = await tenant
          .select({ id: schema.projects.id, repo: schema.projects.repoFullName })
          .from(schema.projects)
          .where(
            and(
              eq(schema.projects.workspaceId, ws.workspace.id),
              eq(schema.projects.sample, false),
              isNull(schema.projects.installationId),
            ),
          );
        let relinked = 0;
        for (const p of stale) {
          if (!(await repositoryReachable(token, p.repo))) continue;
          await tenant
            .update(schema.projects)
            .set({ installationId, githubDisconnectedAt: null })
            .where(eq(schema.projects.id, p.id));
          relinked++;
        }
        await tenant.insert(schema.auditEvents).values({
          workspaceId: ws.workspace.id,
          actorUserId: user.id,
          actorLabel: user.name,
          tag: "REPO",
          text:
            `Connected the GitHub App on ${info.accountLogin}` +
            (relinked ? ` · re-linked ${relinked} project${relinked === 1 ? "" : "s"}` : ""),
          projectSlug: "workspace",
        });
      });
      return c.redirect(back("connected"), 302);
    },
  )

  /** The wizard's debounced typeahead; nothing is cached and nothing is stored. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/github/repositories", {
      tags: ["github"],
      summary: "Search repositories the workspace's GitHub App installation can reach",
      guard: admin,
      response: GithubRepoPage,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const row = await installationOf(workspace.id);
      const page = await searchRepositories(row, c.req.query("q") ?? "", 20);
      return c.json(GithubRepoPage.parse(page));
    },
  )

  /** Runs when a repository is picked: where its `dbt_project.yml` is, and what it declares. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/github/repositories/:owner/:repo/dbt-project", {
      tags: ["github"],
      summary: "Probe a repository for its dbt_project.yml",
      guard: admin,
      response: DbtProbe,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const row = await installationOf(workspace.id);
      const owner = c.req.param("owner") as string;
      const repo = c.req.param("repo") as string;
      const token = await installationToken(row.installationId);
      const branch = c.req.query("branch") || (await defaultBranch(token, `${owner}/${repo}`));
      return c.json(
        DbtProbe.parse(
          await probeDbtProject(token, owner, repo, branch, c.req.query("subdirectory") ?? "/"),
        ),
      );
    },
  );
