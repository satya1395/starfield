import {
  AGENT_RULE_LABELS,
  AGENT_RULE_STATES,
  asDbtLine,
  EnvironmentConfig,
  EnvironmentInput,
  EnvironmentsAction,
  EnvironmentsPage,
  HomeSummary,
  PROJECT_TOKEN_SCOPES,
  ProjectBadges,
  ProjectSettingsAction,
  ProjectSettingsGeneralTab,
  ProjectSettingsMembersTab,
  ProjectSettingsPage,
  ProjectSettingsTokensTab,
  parseTokenScopes,
  RepositoryPage,
  RepositorySettings,
  TOKEN_EXPIRY_DAYS,
} from "@starfield/contracts";
import { minutes } from "@starfield/fixtures";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "../db";
import { readAgentRule } from "../lib/agentReads";
import { mintApiToken } from "../lib/apiTokens";
import { connectionAllowedFor } from "../lib/connections";
import { queueConnectionTest } from "../lib/connectionTests";
import {
  type AppContext,
  initialsOf,
  requireProject,
  requireProjectRole,
  requireUser,
  requireWorkspace,
} from "../lib/context";
import { freshnessOf, type SourceAge } from "../lib/freshness";
import { badRequest, notFound } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";
import { assertCanAddEnvironment, SAMPLE_SECRET } from "../lib/plan";
import { ago } from "../lib/time";
import { cronOf, nextRunLabel } from "../scheduler/cron";
import { longDate, publicRunId, toRunListItem } from "./mappers";

type Vars = AppContext["var"];
const guard = [requireUser, requireWorkspace, requireProject] as const;

const toEnvConfig = (
  e: typeof schema.environments.$inferSelect,
  conn: typeof schema.connections.$inferSelect | undefined,
  jobs: number,
): EnvironmentConfig => ({
  id: e.slug,
  slug: e.slug,
  name: e.name,
  kind: e.kind,
  connectionId: conn?.slug ?? "",
  connectionName: conn?.name ?? "",
  database: e.database,
  schema: e.schema,
  size: e.size as EnvironmentConfig["size"],
  threads: e.threads,
  role: e.role,
  jobs,
  contributesToLineage: e.contributesToLineage,
});

const PRODUCTION_CONTRIBUTES = "The production environment always contributes to lineage.";

/**
 * `contributes_to_lineage` is the flag that makes an upgrade probe safe: a job on
 * another dbt line may only build where its artifacts are not the project's lineage. So the flag
 * cannot be turned back on while such a job still points here, and production — the one
 * environment that is authoritative over `models` — can never be turned off.
 */
async function assertLineageFlag(
  environmentId: string | null,
  kind: string,
  contributesToLineage: boolean,
) {
  if (kind === "production" && !contributesToLineage) throw badRequest(PRODUCTION_CONTRIBUTES);
  if (!contributesToLineage || !environmentId) return;
  const [agg] = await getDb()
    .select({ probes: count() })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.environmentId, environmentId), isNotNull(schema.jobs.dbtVersion)));
  const probes = agg?.probes ?? 0;
  if (probes > 0)
    throw badRequest(
      `${probes} job(s) on this environment build on another dbt line; move them first.`,
    );
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2
    ? (s[mid] as number)
    : Math.round(((s[mid - 1] as number) + (s[mid] as number)) / 2);
};

const ageLabel = (lagMinutes: number): string =>
  lagMinutes < 60
    ? `${lagMinutes}m ago`
    : lagMinutes < 1440
      ? `${Math.floor(lagMinutes / 60)}h ago`
      : `${Math.floor(lagMinutes / 1440)}d ago`;

/** The Home glance tiles from their rows; null tiles outside Production (see the contract). */
function homeTiles(input: {
  production: boolean;
  testAgg: { status: string; n: number }[];
  sourceRows: (SourceAge & { name: string })[];
  durationRows: { id: string; durationMs: number | null; startedAt: Date | null }[];
  mainJobName: string;
  slowest: { name: string; ms: number }[];
}): HomeSummary["tiles"] {
  if (!input.production) return { tests: null, freshness: null, duration: null };
  const n = (status: string) => input.testAgg.find((t) => t.status === status)?.n ?? 0;
  const tests = { pass: n("pass"), warn: n("warn"), fail: n("fail"), total: 0 };
  tests.total = tests.pass + tests.warn + tests.fail;
  const states = input.sourceRows.map((s) => ({
    name: s.name,
    age: ageLabel(s.lagMinutes),
    state: freshnessOf(s),
  }));
  const freshness = input.sourceRows.length
    ? {
        fresh: states.filter((s) => s.state === "fresh").length,
        total: states.length,
        rows: states.slice(0, 3),
      }
    : null;
  const cut = Date.now() - 14 * 86_400_000;
  const recent = input.durationRows.filter((r) => (r.startedAt?.getTime() ?? 0) >= cut);
  const prior = input.durationRows.filter((r) => (r.startedAt?.getTime() ?? 0) < cut);
  const ms = (rows: typeof recent) => rows.map((r) => r.durationMs ?? 0).filter((x) => x > 0);
  const duration = recent.length
    ? {
        job: input.mainJobName,
        medianMs: median(ms(recent)),
        priorMedianMs: prior.length ? median(ms(prior)) : null,
        points: ms(recent.slice(0, 14)).reverse(),
        since: (() => {
          const first = recent.slice(0, 14).at(-1)?.startedAt;
          return first ? `${months[first.getUTCMonth()]} ${first.getUTCDate()}` : null;
        })(),
        slowest: input.slowest[0] ?? null,
      }
    : null;
  return { tests, freshness, duration };
}

export const projectSettingsRoutes = newRouter<Vars>()
  // --- Environments --------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/environments", {
      tags: ["projects"],
      summary: "List a project's environments and the connections they use",
      guard,
      response: EnvironmentsPage,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const db = getDb();
      // Query 1: this project's environments, their connection (whichever ones it actually
      // references, not the whole workspace table) and a job count, in one join + group by.
      const rows = await db
        .select({
          env: schema.environments,
          conn: schema.connections,
          jobs: count(schema.jobs.id),
        })
        .from(schema.environments)
        .leftJoin(schema.connections, eq(schema.connections.id, schema.environments.connectionId))
        .leftJoin(schema.jobs, eq(schema.jobs.environmentId, schema.environments.id))
        .where(eq(schema.environments.projectId, p.id))
        .groupBy(schema.environments.id, schema.connections.id)
        .orderBy(asc(schema.environments.createdAt));
      const inUseIds = Array.from(new Set(rows.map((r) => r.env.connectionId)));
      // Query 2: usage of those connections across the whole workspace, plus the workspace's
      // total connection count as a scalar subquery, aggregated in one pass.
      const usage = inUseIds.length
        ? await db
            .select({
              connectionId: schema.environments.connectionId,
              envCount: count(schema.environments.id),
              projectCount: sql<number>`count(distinct ${schema.environments.projectId})::int`,
              workspaceConnections: sql<number>`(select count(*)::int from ${schema.connections} where ${schema.connections.workspaceId} = ${workspace.id} and ${schema.connections.secretArn} <> ${SAMPLE_SECRET})`,
            })
            .from(schema.environments)
            .where(
              and(
                eq(schema.environments.workspaceId, workspace.id),
                inArray(schema.environments.connectionId, inUseIds),
              ),
            )
            .groupBy(schema.environments.connectionId)
        : [];
      const [connCountRow] = usage.length
        ? []
        : await db
            .select({ n: count() })
            .from(schema.connections)
            .where(
              and(
                eq(schema.connections.workspaceId, workspace.id),
                sql`${schema.connections.secretArn} <> ${SAMPLE_SECRET}`,
              ),
            );
      const workspaceConnections = usage[0]?.workspaceConnections ?? connCountRow?.n ?? 0;
      const now = Date.now();
      return c.json(
        EnvironmentsPage.parse({
          environments: rows.map((r) => toEnvConfig(r.env, r.conn ?? undefined, r.jobs)),
          inUse: inUseIds.map((id) => {
            const cn = rows.find((r) => r.env.connectionId === id)?.conn;
            const u = usage.find((x) => x.connectionId === id);
            const here = u?.envCount ?? 0;
            const projectsUsing = u?.projectCount ?? 0;
            const warn = cn?.keyExpiresAt
              ? cn.keyExpiresAt.getTime() - now < 30 * 86_400_000
              : false;
            const testStatus = cn?.lastTestStatus ?? "never";
            return {
              connectionId: cn?.slug ?? id,
              name: cn?.name ?? id,
              type: cn?.type ?? "Postgres",
              meta: [
                cn?.account ?? "",
                cn?.role ? `role ${cn.role}` : "",
                cn?.authMethod.toLowerCase() ?? "",
              ]
                .filter(Boolean)
                .join(" · "),
              usedBy: `${here} environment${here === 1 ? "" : "s"} here · ${projectsUsing} project${projectsUsing === 1 ? "" : "s"}`,
              keyLine: cn?.keyExpiresAt
                ? warn
                  ? `Key expires ${longDate(cn.keyExpiresAt)} · in ${Math.ceil((cn.keyExpiresAt.getTime() - now) / 86_400_000)} days`
                  : `Key valid until ${longDate(cn.keyExpiresAt)}`
                : "No expiry",
              warning: warn,
              testing: testStatus === "testing",
              status:
                testStatus === "ok" ? "connected" : testStatus === "fail" ? "failed" : "never",
              lastTest: cn?.lastTestAt
                ? `${testStatus === "ok" ? "Passed" : testStatus === "fail" ? "Failed" : "Tested"} ${ago(cn.lastTestAt)}${cn.lastTestMessage ? ` · ${cn.lastTestMessage}` : ""}`
                : "Never tested",
            };
          }),
          workspaceConnections,
        }),
      );
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/environments", {
      tags: ["projects"],
      summary: "Create an environment for a project",
      guard: [...guard, requireProjectRole("admin")],
      body: EnvironmentInput,
      response: EnvironmentConfig,
      status: 201,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const input = EnvironmentInput.parse(await c.req.json());
      if (p.sample) throw badRequest("The sample project keeps its one environment.");
      await assertCanAddEnvironment(workspace, p.id, input.kind);
      const db = getDb();
      const [conn] = await db
        .select()
        .from(schema.connections)
        .where(
          and(
            eq(schema.connections.workspaceId, workspace.id),
            eq(schema.connections.slug, input.connectionId),
          ),
        )
        .limit(1);
      if (!conn || conn.secretArn === SAMPLE_SECRET) throw badRequest("Unknown connection");
      if (!connectionAllowedFor(conn, p.slug))
        throw badRequest(`Connection ${conn.name} is not available to this project`);
      await assertLineageFlag(null, input.kind, input.contributesToLineage);
      const [e] = await db
        .insert(schema.environments)
        .values({
          // A CI environment is a per-pull-request schema that never fed the project's lineage
          // (the pre-0019 rule was "ingest unless kind is ci"); keep that true for new ones.
          contributesToLineage: input.kind === "ci" ? false : input.contributesToLineage,
          workspaceId: workspace.id,
          projectId: p.id,
          slug: input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
          name: input.name,
          kind: input.kind,
          connectionId: conn.id,
          database: conn.account.split(" · ")[1] ?? "",
          schema: input.schema,
          size: input.size,
          threads: input.threads,
          role: conn.role,
        })
        .returning();
      if (!e) throw badRequest("Could not create environment");
      return c.json(EnvironmentConfig.parse(toEnvConfig(e, conn, 0)), 201);
    },
  )
  .openapi(
    defineRoute("put", "/api/workspaces/:workspace/projects/:project/environments/:id", {
      tags: ["projects"],
      summary: "Update an environment",
      guard: [...guard, requireProjectRole("admin")],
      body: EnvironmentInput,
      response: EnvironmentConfig,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const input = EnvironmentInput.parse(await c.req.json());
      if (p.sample)
        throw badRequest("The sample project's environment builds in its temporary database only.");
      const db = getDb();
      const [conn] = await db
        .select()
        .from(schema.connections)
        .where(
          and(
            eq(schema.connections.workspaceId, workspace.id),
            eq(schema.connections.slug, input.connectionId),
          ),
        )
        .limit(1);
      if (!conn || conn.secretArn === SAMPLE_SECRET) throw badRequest("Unknown connection");
      if (!connectionAllowedFor(conn, p.slug))
        throw badRequest(`Connection ${conn.name} is not available to this project`);
      const [before] = await db
        .select()
        .from(schema.environments)
        .where(
          and(
            eq(schema.environments.projectId, p.id),
            eq(schema.environments.slug, c.req.param("id") as string),
          ),
        )
        .limit(1);
      if (!before) throw notFound("Environment not found");
      // The update never moves an environment's kind; the stored one decides.
      await assertLineageFlag(before.id, before.kind, input.contributesToLineage);
      const [e] = await db
        .update(schema.environments)
        .set({
          contributesToLineage: input.contributesToLineage,
          connectionId: conn.id,
          database: conn.account.split(" · ")[1] ?? "",
          schema: input.schema,
          size: input.size,
          threads: input.threads,
          role: conn.role,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.environments.projectId, p.id),
            eq(schema.environments.slug, c.req.param("id") as string),
          ),
        )
        .returning();
      if (!e) throw notFound("Environment not found");
      const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.environmentId, e.id));
      return c.json(EnvironmentConfig.parse(toEnvConfig(e, conn, jobs.length)));
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/environments/actions", {
      tags: ["projects"],
      summary: "Test, delete or promote an environment",
      guard: [...guard, requireProjectRole("admin")],
      body: EnvironmentsAction,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const body = EnvironmentsAction.parse(await c.req.json());
      const db = getDb();
      if (body.action === "test" || body.action === "test_all") {
        const envs = await db
          .select()
          .from(schema.environments)
          .where(eq(schema.environments.projectId, p.id));
        const ids = new Set(envs.map((e) => e.connectionId));
        const conns = ids.size
          ? await db
              .select()
              .from(schema.connections)
              .where(
                and(
                  eq(schema.connections.workspaceId, workspace.id),
                  inArray(schema.connections.id, [...ids]),
                ),
              )
          : [];
        for (const cn of conns) {
          if (body.action === "test" && cn.slug !== body.connectionId) continue;
          if (!connectionAllowedFor(cn, p.slug)) continue;
          await queueConnectionTest(cn, c.get("user").name);
        }
      }
      if (body.action === "delete" && body.id) {
        const [e] = await db
          .select()
          .from(schema.environments)
          .where(
            and(eq(schema.environments.projectId, p.id), eq(schema.environments.slug, body.id)),
          )
          .limit(1);
        if (e && e.kind !== "production") {
          // Deleting an environment removes its jobs and their run history (steps, logs, results,
          // artifact rows cascade from runs). Stored artifact files age out via bucket lifecycle.
          const [agg] = await db
            .select({ jobs: count() })
            .from(schema.jobs)
            .where(eq(schema.jobs.environmentId, e.id));
          const jobs = agg?.jobs ?? 0;
          await db.delete(schema.runs).where(eq(schema.runs.environmentId, e.id));
          await db.delete(schema.jobs).where(eq(schema.jobs.environmentId, e.id));
          await db.delete(schema.environments).where(eq(schema.environments.id, e.id));
          await db.insert(schema.auditEvents).values({
            workspaceId: workspace.id,
            actorLabel: c.get("user").name,
            actorUserId: c.get("user").id,
            tag: "SETTINGS",
            text: `Deleted environment ${e.name} with ${jobs} job${jobs === 1 ? "" : "s"} and their run history`,
            projectSlug: p.slug,
          });
        }
      }
      if (body.action === "set_production" && body.id) {
        const envs = await db
          .select()
          .from(schema.environments)
          .where(eq(schema.environments.projectId, p.id));
        // Promoting a non-contributing environment would make a probe's build authoritative over
        // `models`; turn the flag on first.
        const target = envs.find((e) => e.slug === body.id);
        if (!target) throw notFound("Environment not found");
        if (!target.contributesToLineage) throw badRequest(PRODUCTION_CONTRIBUTES);
        for (const e of envs) {
          const kind =
            e.slug === body.id ? "production" : e.kind === "production" ? "custom" : e.kind;
          if (kind !== e.kind)
            await db
              .update(schema.environments)
              .set({ kind })
              .where(eq(schema.environments.id, e.id));
        }
      }
      return c.json({ ok: true });
    },
  )

  // --- Repository ----------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/repository", {
      tags: ["projects"],
      summary: "Get the project's connected repository",
      guard,
      response: RepositoryPage,
    }),
    async (c) => {
      const p = c.get("project");
      const [r] = await getDb()
        .select()
        .from(schema.repositories)
        .where(eq(schema.repositories.projectId, p.id))
        .limit(1);
      if (!r) throw notFound("Repository not connected");
      return c.json(
        RepositoryPage.parse({
          fullName: p.repoFullName,
          url: `https://github.com/${p.repoFullName}`,
          lastSynced: ago(p.lastSyncedAt),
          sha: r.sha,
          settings: { branch: p.repoBranch, subdirectory: p.repoSubdirectory },
        }),
      );
    },
  )
  .openapi(
    defineRoute("put", "/api/workspaces/:workspace/projects/:project/repository/settings", {
      tags: ["projects"],
      summary: "Update the repository's branch and subdirectory",
      guard: [...guard, requireProjectRole("admin")],
      body: RepositorySettings,
      response: RepositorySettings,
    }),
    async (c) => {
      const p = c.get("project");
      const input = RepositorySettings.parse(await c.req.json());
      const db = getDb();
      await db
        .update(schema.projects)
        .set({
          repoBranch: input.branch,
          repoSubdirectory: input.subdirectory,
          updatedAt: new Date(),
        })
        .where(eq(schema.projects.id, p.id));
      return c.json(RepositorySettings.parse(input));
    },
  )

  // --- Project settings ------------------------------------------------------
  // Base payload: nav, header, Notifications and Danger-zone facts only. General/Members/Tokens
  // load their own data per tab (below) so opening one tab does not pay for the others.
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/settings", {
      tags: ["projects"],
      summary: "Get the project settings base payload",
      guard,
      response: ProjectSettingsPage,
    }),
    async (c) => {
      const p = c.get("project");
      const { membership } = c.get("tenant");
      const [jobsAgg] = await getDb()
        .select({ n: count() })
        .from(schema.jobs)
        .where(eq(schema.jobs.projectId, p.id));
      return c.json(
        ProjectSettingsPage.parse({
          general: {
            name: p.name,
            slug: p.slug,
            description: p.description,
            ownerTeamId: p.ownerTeam,
            dbtVersion: asDbtLine(p.dbtVersion),
            timezone: p.timezone,
            logRetention: p.logRetention,
            artifacts: p.artifacts,
          },
          notifications: membership.prefs,
          schedulerPaused: p.schedulerPaused,
          jobsCount: jobsAgg?.n ?? 0,
        }),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/settings/general", {
      tags: ["projects"],
      summary: "Get the project settings General tab",
      guard,
      response: ProjectSettingsGeneralTab,
    }),
    async (c) => {
      const p = c.get("project");
      const vars = await getDb()
        .select()
        .from(schema.projectEnvVars)
        .where(eq(schema.projectEnvVars.projectId, p.id))
        .orderBy(asc(schema.projectEnvVars.createdAt));
      return c.json(
        ProjectSettingsGeneralTab.parse({
          general: {
            name: p.name,
            slug: p.slug,
            description: p.description,
            ownerTeamId: p.ownerTeam,
            dbtVersion: asDbtLine(p.dbtVersion),
            timezone: p.timezone,
            logRetention: p.logRetention,
            artifacts: p.artifacts,
          },
          envVars: vars.map((v) => ({
            key: v.key,
            value: v.secret ? "" : v.value,
            secret: v.secret,
          })),
        }),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/settings/members", {
      tags: ["projects"],
      summary: "Get the project settings Members tab",
      guard,
      response: ProjectSettingsMembersTab,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace, user } = c.get("tenant");
      const db = getDb();
      const [grants, invitesRows, adminAgg] = await Promise.all([
        db
          .select({ g: schema.projectGrants, u: schema.users, m: schema.memberships })
          .from(schema.projectGrants)
          .innerJoin(schema.users, eq(schema.users.id, schema.projectGrants.userId))
          .innerJoin(
            schema.memberships,
            and(
              eq(schema.memberships.userId, schema.users.id),
              eq(schema.memberships.workspaceId, workspace.id),
            ),
          )
          .where(eq(schema.projectGrants.projectId, p.id)),
        // Pending means still outstanding: an accepted, declined or expired invitation is history.
        db
          .select()
          .from(schema.invites)
          .where(
            and(
              eq(schema.invites.projectId, p.id),
              isNull(schema.invites.acceptedAt),
              isNull(schema.invites.declinedAt),
              gt(schema.invites.expiresAt, sql`now()`),
            ),
          ),
        db
          .select({ n: count() })
          .from(schema.memberships)
          .where(
            and(
              eq(schema.memberships.workspaceId, workspace.id),
              inArray(schema.memberships.role, ["owner", "admin"]),
            ),
          )
          .then((r) => r[0]),
      ]);
      const authOf = (m: typeof schema.memberships.$inferSelect) =>
        m.role === "service"
          ? "API token"
          : m.identity === "okta"
            ? "SSO · Okta"
            : "Password + 2FA";
      return c.json(
        ProjectSettingsMembersTab.parse({
          members: grants.map(({ g, u, m }) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            initials: initialsOf(u.name),
            role: g.role,
            lastActive: m.lastActiveAt ? ago(m.lastActiveAt) : "never",
            auth: authOf(m),
            you: u.id === user.id,
          })),
          adminCount: adminAgg?.n ?? 0,
          pending: invitesRows.map((i) => ({
            email: i.email,
            role: i.role[0]?.toUpperCase() + i.role.slice(1),
            when: `Invited ${ago(i.createdAt)}`,
          })),
        }),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/settings/tokens", {
      tags: ["projects"],
      summary: "Get the project settings Tokens tab",
      guard,
      response: ProjectSettingsTokensTab,
    }),
    async (c) => {
      const p = c.get("project");
      const tokens = await getDb()
        .select()
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.projectId, p.id))
        .orderBy(asc(schema.apiTokens.createdAt));
      return c.json(
        ProjectSettingsTokensTab.parse({
          tokens: tokens.map((t) => ({
            id: t.id,
            name: t.name,
            prefix: t.prefix,
            scope: t.scope,
            lastUsed: t.lastUsedAt ? ago(t.lastUsedAt) : "never",
            expires: t.expiresAt ? longDate(t.expiresAt) : "never",
          })),
        }),
      );
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects/:project/settings/actions", {
      tags: ["projects"],
      summary: "Apply a project settings action",
      guard,
      body: ProjectSettingsAction,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace, user, membership } = c.get("tenant");
      const body = ProjectSettingsAction.parse(await c.req.json());
      const db = getDb();
      const adminOnly = [
        "save_general",
        "add_member",
        "set_role",
        "remove_member",
        "revoke_invite",
        "create_token",
        "revoke_token",
        "set_agent_rule",
        "pause",
        "resume",
        "delete",
      ];
      if (adminOnly.includes(body.action) && c.get("projectRole") !== "admin")
        throw badRequest("This action needs the admin role on the project");
      switch (body.action) {
        case "save_general":
          if (body.general)
            await db
              .update(schema.projects)
              .set({
                name: body.general.name,
                slug: body.general.slug,
                description: body.general.description,
                ownerTeam: body.general.ownerTeamId,
                dbtVersion: body.general.dbtVersion,
                timezone: body.general.timezone,
                logRetention: body.general.logRetention,
                artifacts: body.general.artifacts,
                updatedAt: new Date(),
              })
              .where(eq(schema.projects.id, p.id));
          break;
        case "add_member": {
          // Only someone who is already a member of this workspace can be given a project grant.
          const [m] = await db
            .select({ userId: schema.memberships.userId })
            .from(schema.memberships)
            .where(
              and(
                eq(schema.memberships.workspaceId, workspace.id),
                eq(schema.memberships.userId, body.memberId ?? ""),
              ),
            )
            .limit(1);
          if (!m) throw badRequest("That person is not a member of this workspace");
          await db.insert(schema.projectGrants).values({
            workspaceId: workspace.id,
            projectId: p.id,
            userId: m.userId,
            role: (body.role as "admin" | "developer" | "viewer") ?? "developer",
          });
          break;
        }
        case "set_role":
          if (body.memberId && body.role && body.role !== "service")
            await db
              .update(schema.projectGrants)
              .set({ role: body.role as "admin" | "developer" | "viewer" })
              .where(
                and(
                  eq(schema.projectGrants.projectId, p.id),
                  eq(schema.projectGrants.userId, body.memberId),
                ),
              );
          break;
        case "remove_member":
          if (body.memberId && body.memberId !== user.id)
            await db
              .delete(schema.projectGrants)
              .where(
                and(
                  eq(schema.projectGrants.projectId, p.id),
                  eq(schema.projectGrants.userId, body.memberId),
                ),
              );
          break;
        case "revoke_invite":
          if (body.email)
            await db
              .delete(schema.invites)
              .where(and(eq(schema.invites.projectId, p.id), eq(schema.invites.email, body.email)));
          break;
        case "set_notification":
          if (body.key && body.key in membership.prefs)
            await db
              .update(schema.memberships)
              .set({ prefs: { ...membership.prefs, [body.key]: Boolean(body.value) } })
              .where(eq(schema.memberships.id, membership.id));
          break;
        case "create_token": {
          // Only scopes a route accepts, space-separated; every token gets the base scope, so it
          // can always reach the MCP server.
          const scopes = body.tokenScope?.trim() ? parseTokenScopes(body.tokenScope) : null;
          if (!scopes) throw badRequest(`Scopes must be among ${PROJECT_TOKEN_SCOPES.join(", ")}`);
          const scope = scopes.join(" ");
          const name = body.tokenName?.trim() ?? "";
          if (!name) throw badRequest("Give the token a name");
          const days = body.tokenExpiryDays ?? 90;
          if (!(TOKEN_EXPIRY_DAYS as readonly number[]).includes(days))
            throw badRequest(`Expiry must be one of ${TOKEN_EXPIRY_DAYS.join(", ")} days`);
          const minted = mintApiToken();
          const [created] = await db
            .insert(schema.apiTokens)
            .values({
              workspaceId: workspace.id,
              projectId: p.id,
              name,
              prefix: minted.prefix,
              hash: minted.hash,
              scope,
              expiresAt: new Date(Date.now() + days * 86_400_000),
              client: body.tokenClient ?? null,
              createdByUserId: user.id,
            })
            .returning({ id: schema.apiTokens.id });
          await db.insert(schema.auditEvents).values({
            workspaceId: workspace.id,
            actorUserId: user.id,
            actorLabel: user.name,
            tag: "TOKEN",
            text: `Created API token ${name} (${scope}, ${days} days)`,
            projectSlug: p.slug,
          });
          // Shown once: only the hash is kept.
          return c.json({ ok: true, token: minted.token, tokenId: created?.id });
        }
        case "revoke_token": {
          if (!body.tokenId) break;
          const revoked = await db
            .delete(schema.apiTokens)
            .where(and(eq(schema.apiTokens.projectId, p.id), eq(schema.apiTokens.id, body.tokenId)))
            .returning({ name: schema.apiTokens.name });
          if (revoked[0])
            await db.insert(schema.auditEvents).values({
              workspaceId: workspace.id,
              actorUserId: user.id,
              actorLabel: user.name,
              tag: "TOKEN",
              text: `Revoked API token ${revoked[0].name}`,
              projectSlug: p.slug,
            });
          break;
        }
        case "set_agent_rule": {
          if (!body.agentRule) throw badRequest("agentRule is required");
          const before = await readAgentRule({ workspaceId: workspace.id, projectId: p.id });
          await db
            .update(schema.projects)
            .set({ agentRule: body.agentRule, updatedAt: new Date() })
            .where(
              and(eq(schema.projects.workspaceId, workspace.id), eq(schema.projects.id, p.id)),
            );
          const changed = AGENT_RULE_STATES.filter((s) => before[s] !== body.agentRule?.[s]).map(
            (s) =>
              `${AGENT_RULE_LABELS[s]} ${body.agentRule?.[s] === "hold" ? "held back" : "sent with a warning"}`,
          );
          if (changed.length)
            await db.insert(schema.auditEvents).values({
              workspaceId: workspace.id,
              actorUserId: user.id,
              actorLabel: user.name,
              tag: "AGENT",
              text: `Changed what agents get: ${changed.join(", ")}`,
              projectSlug: p.slug,
            });
          break;
        }
        case "pause":
        case "resume":
          await db
            .update(schema.projects)
            .set({ schedulerPaused: body.action === "pause", updatedAt: new Date() })
            .where(eq(schema.projects.id, p.id));
          break;
        case "delete":
          if (p.sample) throw badRequest("The sample project cannot be deleted");
          // Jobs, environments, runs, tokens and grants go with it (foreign keys cascade).
          await db.delete(schema.projects).where(eq(schema.projects.id, p.id));
          await db.insert(schema.auditEvents).values({
            workspaceId: workspace.id,
            actorUserId: user.id,
            actorLabel: user.name,
            tag: "SETTINGS",
            text: `Deleted project ${p.name}`,
            projectSlug: p.slug,
          });
          break;
      }
      return c.json({ ok: true });
    },
  )

  // --- Home aggregate ------------------------------------------------------
  /**
   * What needs a decision now: the attention strip, the last run, the failing tests and the
   * schedule. Four queries, no full-table loads; recent runs come from `GET /runs?pageSize=6`.
   */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/home", {
      tags: ["projects"],
      summary: "Get the project Home aggregate",
      guard,
      response: HomeSummary,
    }),
    async (c) => {
      const p = c.get("project");
      const { workspace } = c.get("tenant");
      const requested = c.req.query("env");
      const db = getDb();
      const envRows = await db
        .select({
          env: schema.environments,
          conn: { name: schema.connections.name, keyExpiresAt: schema.connections.keyExpiresAt },
        })
        .from(schema.environments)
        .leftJoin(
          schema.connections,
          and(
            eq(schema.connections.id, schema.environments.connectionId),
            eq(schema.connections.workspaceId, workspace.id),
          ),
        )
        .where(eq(schema.environments.projectId, p.id));
      // Without `env`, Home shows whichever environment is production now, whatever its slug.
      const selected = requested
        ? envRows.find((r) => r.env.slug === requested)
        : envRows.find((r) => r.env.kind === "production");
      if (!selected) throw notFound("Environment not found");
      const env = selected.env;
      const conn = selected.conn;
      // Production's view also counts its pull-request builds.
      const scopeIds = envRows
        .filter((r) => r.env.id === env.id || (env.kind === "production" && r.env.kind === "ci"))
        .map((r) => r.env.id);

      const [lastRuns, jobRows, attentionRows] = await Promise.all([
        db
          .select({ run: schema.runs, actorName: schema.users.name })
          .from(schema.runs)
          .leftJoin(schema.users, eq(schema.users.id, schema.runs.triggeredByUserId))
          .where(
            and(
              eq(schema.runs.projectId, p.id),
              inArray(schema.runs.environmentId, scopeIds),
              sql`${schema.runs.status} not in ('running','queued')`,
            ),
          )
          .orderBy(desc(sql`coalesce(${schema.runs.startedAt}, ${schema.runs.createdAt})`))
          .limit(1),
        db
          .select({
            job: schema.jobs,
            running: sql<boolean>`exists (
            select 1 from ${schema.runs} r
            where r.job_id = ${schema.jobs.id} and r.status in ('running','queued'))`,
          })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.projectId, p.id), eq(schema.jobs.environmentId, env.id)))
          .orderBy(schema.jobs.createdAt),
        // One pass for everything the attention strip and the failing-tests card need:
        // the failing tests, the most overdue source, and the run those failures date from.
        db.execute<{ kind: string; name: string; detail: string; rows: number }>(sql`
        (select 'test' as kind, name, model as detail, rows
           from tests
          where project_id = ${p.id} and status = 'fail' and muted = false
          order by rows desc limit 5)
        union all
        (select 'source' as kind, name,
                note || '|' || lag_minutes || '|' || warn_after as detail, lag_minutes as rows
           from sources
          where project_id = ${p.id}
            and (snoozed_until is null or snoozed_until < now())
            and (right(history, 1) = 'f' or lag_minutes >= (case
                  when warn_after like '%h' then replace(warn_after, 'h', '')::int * 60
                  when warn_after like '%d' then replace(warn_after, 'd', '')::int * 1440
                  when warn_after like '%m' then replace(warn_after, 'm', '')::int
                  else 120 end))
          order by lag_minutes desc limit 1)
        union all
        (select 'lastfail' as kind, number::text as name, '' as detail,
                (extract(epoch from now() - coalesce(started_at, created_at)) / 60)::int as rows
           from runs
          where project_id = ${p.id}
            and ${inArray(schema.runs.environmentId, scopeIds)}
            and status = 'failed'
          order by coalesce(started_at, created_at) desc limit 1)`),
      ]);

      const last = lastRuns[0] ?? null;
      const rows = attentionRows.rows;
      const failing = rows.filter((r) => r.kind === "test");
      const staleRow = rows.find((r) => r.kind === "source");
      const lastFailedRow = rows.find((r) => r.kind === "lastfail");
      const lastFailedNumber = lastFailedRow?.name ?? null;
      const keyDays = conn?.keyExpiresAt
        ? Math.ceil((conn.keyExpiresAt.getTime() - Date.now()) / 86_400_000)
        : null;
      const attention: HomeSummary["attention"] = [];
      if (failing.length && lastFailedNumber)
        attention.push({
          id: "att_tests",
          kind: "tests",
          severity: "error",
          title: `${failing.length} test${failing.length === 1 ? "" : "s"} failing since run #${lastFailedNumber}`,
          body: failing.map((t) => t.name).join(" · "),
          primary: {
            label: `Open run #${lastFailedNumber}`,
            to: `runs/${publicRunId(Number(lastFailedNumber))}`,
          },
          secondary: { label: "Snooze 1h", action: "snooze" },
        });
      if (staleRow) {
        const [note, lag, warnAfter] = staleRow.detail.split("|");
        const lagMinutes = Number(lag ?? 0);
        // Not old by its own rule, so it is here because its latest check failed.
        const unread = lagMinutes < minutes(warnAfter ?? "");
        attention.push({
          id: `att_${staleRow.name}`,
          kind: "source",
          severity: "warning",
          title: unread
            ? `${staleRow.name}: last freshness check failed`
            : `${staleRow.name} is stale`,
          body: unread
            ? `How old its data is is not known until a check succeeds${note ? ` · ${note}` : ""}`
            : `Last loaded ${Math.floor(lagMinutes / 60)} h ago · SLA ${warnAfter}${note ? ` · ${note}` : ""}`,
          primary: { label: "View source", to: "sources" },
          secondary: { label: "Snooze 1h", action: "snooze" },
        });
      }
      if (keyDays !== null && keyDays <= 30 && conn)
        attention.push({
          id: "att_key",
          kind: "credential",
          severity: "warning",
          title: `${conn.name} key pair expires in ${keyDays} days`,
          body: `Rotate the key in Workspace → Connections before ${longDate(conn.keyExpiresAt ?? new Date())}`,
          primary: { label: "Rotate key", to: "environments" },
          secondary: { label: "Remind me later", action: "remind" },
        });
      const mainJob =
        jobRows.find((r) => r.job.trigger === "daily")?.job ?? jobRows[0]?.job ?? null;
      const production = env.kind === "production";
      // The glance tiles (Home board): one round of small reads, production only, in parallel.
      const [testAgg, sourceRows, durationRows, stripRows] = await Promise.all([
        production
          ? db
              .select({ status: schema.tests.status, n: count() })
              .from(schema.tests)
              .where(and(eq(schema.tests.projectId, p.id), eq(schema.tests.muted, false)))
              .groupBy(schema.tests.status)
          : [],
        production
          ? db
              .select({
                name: schema.sources.name,
                lagMinutes: schema.sources.lagMinutes,
                warnAfter: schema.sources.warnAfter,
                errorAfter: schema.sources.errorAfter,
                history: schema.sources.history,
              })
              .from(schema.sources)
              .where(eq(schema.sources.projectId, p.id))
              .orderBy(desc(schema.sources.lagMinutes))
          : [],
        production && mainJob
          ? db
              .select({
                id: schema.runs.id,
                durationMs: schema.runs.durationMs,
                startedAt: schema.runs.startedAt,
              })
              .from(schema.runs)
              .where(
                and(
                  eq(schema.runs.jobId, mainJob.id),
                  inArray(schema.runs.status, ["succeeded", "warning"]),
                  sql`${schema.runs.startedAt} >= now() - interval '28 days'`,
                ),
              )
              .orderBy(desc(schema.runs.startedAt))
          : [],
        db
          .select({ number: schema.runs.number, status: schema.runs.status })
          .from(schema.runs)
          .where(
            and(
              eq(schema.runs.projectId, p.id),
              inArray(schema.runs.environmentId, scopeIds),
              sql`${schema.runs.status} not in ('running','queued')`,
            ),
          )
          .orderBy(desc(sql`coalesce(${schema.runs.startedAt}, ${schema.runs.createdAt})`))
          .limit(14),
      ]);
      const tiles = homeTiles({
        production,
        testAgg,
        sourceRows,
        durationRows,
        mainJobName: mainJob?.name ?? "",
        slowest:
          production && durationRows[0]
            ? await db
                .select({ name: schema.runResults.name, ms: schema.runResults.executionMs })
                .from(schema.runResults)
                .where(
                  and(
                    eq(schema.runResults.runId, durationRows[0].id),
                    eq(schema.runResults.type, "model"),
                  ),
                )
                .orderBy(desc(schema.runResults.executionMs))
                .limit(1)
            : [],
      });
      return c.json(
        HomeSummary.parse({
          tiles,
          strip: stripRows.reverse().map((r) => ({ id: publicRunId(r.number), status: r.status })),
          attention,
          lastRun: last ? toRunListItem(last.run, env.slug, last.actorName) : null,
          failingTests: lastFailedNumber
            ? failing.map((t) => ({ name: t.name, model: t.detail, rows: t.rows }))
            : [],
          failingSince:
            failing.length && lastFailedNumber
              ? {
                  label: `#${lastFailedNumber}`,
                  runId: publicRunId(Number(lastFailedNumber)),
                  when: ageLabel(Number(lastFailedRow?.rows ?? 0)),
                }
              : null,
          scheduled: jobRows
            .filter((r) => r.job.trigger !== "pr")
            .map((r) => ({
              id: r.job.slug,
              name: r.job.name,
              next: !r.job.enabled
                ? "Paused"
                : r.running
                  ? "Running now"
                  : r.job.nextRunAt
                    ? nextRunLabel(r.job.nextRunAt)
                    : r.job.nextRunLabel,
              cron:
                r.job.trigger === "merge"
                  ? "webhook: github push"
                  : (cronOf(r.job.trigger, r.job.cron) ?? null),
              at:
                r.job.enabled && !r.running && r.job.nextRunAt
                  ? r.job.nextRunAt.toISOString().slice(11, 16)
                  : null,
            })),
          ci: jobRows.some((r) => r.job.trigger === "pr" && r.job.enabled)
            ? { branch: p.repoBranch, label: "slim builds" }
            : null,
          schedulerPaused: p.schedulerPaused,
          mainJob: { id: mainJob?.slug ?? "", name: mainJob?.name ?? "" },
        }),
      );
    },
  )

  // --- Sidebar badges --------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/badges", {
      tags: ["projects"],
      summary: "Get a project's sidebar badge counts",
      guard,
      response: ProjectBadges,
    }),
    async (c) => {
      const p = c.get("project");
      const db = getDb();
      const [[lastRun], [testsFailedAgg], sourcesRows, [issuesAgg]] = await Promise.all([
        db
          .select({ status: schema.runs.status })
          .from(schema.runs)
          .where(eq(schema.runs.projectId, p.id))
          .orderBy(desc(schema.runs.startedAt), desc(schema.runs.number))
          .limit(1),
        db
          .select({ n: count() })
          .from(schema.tests)
          .where(
            and(
              eq(schema.tests.projectId, p.id),
              eq(schema.tests.status, "fail"),
              eq(schema.tests.muted, false),
            ),
          ),
        db
          .select({
            lagMinutes: schema.sources.lagMinutes,
            warnAfter: schema.sources.warnAfter,
            errorAfter: schema.sources.errorAfter,
            history: schema.sources.history,
          })
          .from(schema.sources)
          .where(eq(schema.sources.projectId, p.id)),
        db
          .select({ n: count() })
          .from(schema.issues)
          .where(and(eq(schema.issues.projectId, p.id), eq(schema.issues.status, "open"))),
      ]);
      return c.json(
        ProjectBadges.parse({
          runFailed: lastRun?.status === "failed",
          testsFailed: testsFailedAgg?.n ?? 0,
          staleSources: sourcesRows.some((s) => freshnessOf(s) !== "fresh"),
          openIssues: issuesAgg?.n ?? 0,
        }),
      );
    },
  );
