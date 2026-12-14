import {
  AccessRequest,
  AuditPage,
  AuditQuery,
  asDbtLine,
  BillingPage,
  Channel,
  ChannelInput,
  ChannelsAction,
  ConnectionDetail,
  ConnectionInput,
  ConnectionsAction,
  ConnectionTest,
  ConnectionTestStatus,
  ConnectionUpdate,
  GovernanceInput,
  MembersAction,
  MembersOverview,
  MembersPeoplePage,
  NewProjectInput,
  ProjectGovernance,
  RoleDefinition,
  ServiceAccount,
  WorkspaceChannel,
  WorkspaceGroup,
  WorkspaceProject,
  WorkspaceProjectsAction,
  WorkspaceProjectsPage,
  WorkspaceSettingsAction,
  WorkspaceSettingsPage,
} from "@starfield/contracts";
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db";
import { channelSecrets } from "../lib/channels";
import {
  connectionAllowedFor,
  missingRequiredDetails,
  parseDetails,
  pickSecrets,
  summaryColumns,
} from "../lib/connections";
import { queueConnectionTest, toConnectionTest } from "../lib/connectionTests";
import {
  ALL_PROJECTS,
  type AppContext,
  initialsOf,
  requireUser,
  requireWorkspace,
  requireWorkspaceAdmin,
} from "../lib/context";
import { installationToken, repositoryReachable } from "../lib/github";
import { badRequest, conflict, forbidden, notFound, notImplemented } from "../lib/http";
import { defineRoute, newRouter } from "../lib/openapi";
import { assertCanCreateProject, planOf, SAMPLE_SECRET } from "../lib/plan";
import { newSecretRef, replaceSecret, resolveSecret } from "../lib/secrets";
import { ago } from "../lib/time";
import { cronOf, dueAt, nextRunLabel } from "../scheduler/cron";
import { toConnectionSummary, toWorkspaceMember } from "./mappers";
import { newInviteToken } from "./onboarding";

type Vars = AppContext["var"];
type ConnectionRow = typeof schema.connections.$inferSelect;

async function loadConnection(workspaceId: string, slug: string): Promise<ConnectionRow> {
  const [cn] = await getDb()
    .select()
    .from(schema.connections)
    .where(and(eq(schema.connections.workspaceId, workspaceId), eq(schema.connections.slug, slug)))
    .limit(1);
  if (!cn) throw notFound("Connection not found");
  return cn;
}

/** The sample's database is made per run by the runner: nothing to edit, store or test. */
function refuseSample(cn: ConnectionRow, action: string) {
  if (cn.secretArn === SAMPLE_SECRET)
    throw badRequest(`The sample database is created for each run, so it cannot be ${action}.`);
}

function toLastTest(t: typeof schema.connectionTests.$inferSelect | undefined) {
  if (!t) return null;
  const status = ConnectionTestStatus.safeParse(t.status);
  return status.success ? { status: status.data, message: t.message, at: ago(t.createdAt) } : null;
}

async function connectionDetail(workspaceId: string, slug: string) {
  const db = getDb();
  const cn = await loadConnection(workspaceId, slug);
  const [rows, [test]] = await Promise.all([
    db
      .select({
        project: schema.projects.name,
        projectSlug: schema.projects.slug,
        environment: schema.environments.name,
        environmentSlug: schema.environments.slug,
      })
      .from(schema.environments)
      .innerJoin(schema.projects, eq(schema.projects.id, schema.environments.projectId))
      .where(eq(schema.environments.connectionId, cn.id)),
    db
      .select()
      .from(schema.connectionTests)
      .where(eq(schema.connectionTests.connectionId, cn.id))
      .orderBy(desc(schema.connectionTests.createdAt))
      .limit(1),
  ]);
  const usedBy = rows.length ? [...new Set(rows.map((r) => r.project))].join(", ") : "not used yet";
  const configured = cn.secretArn === "local://duckdb" || cn.credentialsSetAt !== null;
  return {
    ...toConnectionSummary(cn, usedBy, toLastTest(test)),
    details: parseDetails(cn.type, cn.details),
    credentials: {
      configured,
      setAt: cn.credentialsSetAt ? ago(cn.credentialsSetAt) : null,
      setBy: cn.credentialsSetBy,
    },
    lastTest: test ? toConnectionTest(test) : null,
    allowedProjects: cn.allowedProjectIds ?? null,
    environments: rows,
  };
}

/** Seats included in the plan. Billing is the only screen that states this. */
const SEAT_LIMIT = 10;

/** The roles that exist. There is no custom-role builder, so nothing else may be reported. */
const ROLE_IDS = ["owner", "admin", "developer", "viewer"] as const;

const guard = [requireUser, requireWorkspace] as const;
const admin = [requireUser, requireWorkspace, requireWorkspaceAdmin] as const;

/** Matches the ranges the Audit page's range control offers. */
const auditRangeDays = { "24h": 1, "7d": 7, "30d": 30, "1y": 365 } as const;

/**
 * `requireWorkspaceAdmin` lets admins in; the owner role itself is theirs alone to hand out or
 * take away, so the actions that touch it re-check the caller inside the handler.
 */
function requireOwner(membership: { role: string }, message: string) {
  if (membership.role !== "owner") throw forbidden(message);
}

/** Shape of one row of the projects aggregate below; every count comes from SQL. */
interface ProjectRow {
  [key: string]: unknown;
  slug: string;
  name: string;
  description: string;
  paused: boolean;
  archived: boolean;
  owner_team: string;
  models_count: number;
  repo_full_name: string;
  repo_branch: string;
  repo_subdirectory: string;
  dbt_version: string;
  last_status: string | null;
  last_at: Date | null;
  last_job: string | null;
  open_issues: number;
  sources_fresh: number;
  sources_total: number;
  jobs: number;
  environments: { name: string; connectionId: string }[] | null;
  sample: boolean;
}

/**
 * One query for the whole Projects table: latest run per project via `DISTINCT ON`, every count
 * as a correlated aggregate. `users`, `runs`, `issues` and `grants` are never loaded into JS.
 */
async function projectRows(workspaceId: string): Promise<WorkspaceProject[]> {
  const { rows } = await getDb().execute<ProjectRow>(sql`
    select p.slug, p.name, p.description, p.paused, p.archived, p.owner_team, p.sample,
           p.models_count, p.repo_full_name, p.repo_branch, p.repo_subdirectory, p.dbt_version,
           r.status as last_status, coalesce(r.started_at, r.created_at) as last_at,
           r.job_name as last_job,
           (select count(*) from issues i
              where i.project_id = p.id and i.status = 'open')::int as open_issues,
           (select count(*) from sources s
              where s.project_id = p.id and s.lag_minutes < 120)::int as sources_fresh,
           (select count(*) from sources s where s.project_id = p.id)::int as sources_total,
           (select count(*) from jobs j where j.project_id = p.id)::int as jobs,
           (select json_agg(json_build_object('name', e.name, 'connectionId', coalesce(c.slug, ''))
                            order by e.created_at)
              from environments e
              left join connections c on c.id = e.connection_id
             where e.project_id = p.id) as environments
      from projects p
      left join lateral (
        select status, started_at, created_at, job_name from runs
         where runs.project_id = p.id
         order by coalesce(started_at, created_at) desc limit 1
      ) r on true
     where p.workspace_id = ${workspaceId}
     order by p.created_at`);
  return rows.map((p) => ({
    id: p.slug,
    slug: p.slug,
    name: p.name,
    description: p.description,
    health: p.archived
      ? "archived"
      : p.paused
        ? "paused"
        : p.last_status === "running" || p.last_status === "queued"
          ? "running"
          : p.last_status === "failed"
            ? "failing"
            : p.last_status === "warning"
              ? "warning"
              : "healthy",
    lastRun: p.last_at && p.last_job ? { when: ago(new Date(p.last_at)), job: p.last_job } : null,
    openIssues: p.open_issues,
    freshness: { fresh: p.sources_fresh, total: p.sources_total },
    ownerTeamId: p.owner_team,
    jobs: p.jobs,
    models: p.models_count,
    repo: p.repo_full_name,
    branch: p.repo_branch,
    subdirectory: p.repo_subdirectory,
    version: p.dbt_version,
    environments: p.environments ?? [],
    paused: p.paused,
    archived: p.archived,
    sample: p.sample,
  }));
}

/** Grants and inherited admins for one project — loaded by the governance drawer only. */
async function governanceOf(workspaceId: string, slug: string): Promise<ProjectGovernance> {
  const db = getDb();
  const [p] = await db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, workspaceId), eq(schema.projects.slug, slug)))
    .limit(1);
  if (!p) throw notFound("Project not found");
  const [{ rows: grants }, { rows: admins }] = await Promise.all([
    db.execute<{
      kind: "member" | "group";
      id: string;
      name: string;
      sub: string;
      role: "admin" | "developer" | "viewer";
    }>(sql`
      select case when g.user_id is null then 'group' else 'member' end as kind,
             coalesce(u.id::text, g.group_name, '') as id,
             coalesce(u.name, g.group_name, '') as name,
             coalesce(u.email || ' · workspace ' || m.role,
                      coalesce(gr.people, 0) || ' people · ' || coalesce(gr.okta_id, '')) as sub,
             g.role
        from project_grants g
        left join users u on u.id = g.user_id
        left join memberships m on m.user_id = g.user_id and m.workspace_id = g.workspace_id
        left join groups gr on gr.name = g.group_name and gr.workspace_id = g.workspace_id
       where g.project_id = ${p.id}
       order by kind, name`),
    db.execute<{ n: number }>(sql`
      select count(*)::int as n from memberships
       where workspace_id = ${workspaceId} and role in ('owner', 'admin')`),
  ]);
  return {
    slug: p.slug,
    name: p.name,
    repo: p.repoFullName,
    ownerTeamId: p.ownerTeam,
    paused: p.paused,
    archived: p.archived,
    grants,
    inheritedAdmins: admins[0]?.n ?? 0,
  };
}

/**
 * The CI environment is created only when the wizard asked for it (its "Create the CI
 * environment" checkbox, on by default) — never silently. Two projects in one workspace that
 * build through the same connection must not share a pull-request schema, so a CI schema
 * already used on that connection gets the project's slug appended.
 */
async function ciSchemaFor(
  workspaceId: string,
  projectSlug: string,
  connectionId: string,
  wanted: string,
): Promise<string> {
  const db = getDb();
  const [clash] = await db
    .select({ id: schema.environments.id })
    .from(schema.environments)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.environments.projectId))
    .where(
      and(
        eq(schema.projects.workspaceId, workspaceId),
        eq(schema.environments.kind, "ci"),
        eq(schema.environments.connectionId, connectionId),
        eq(schema.environments.schema, wanted),
      ),
    )
    .limit(1);
  return clash ? `${wanted}_${projectSlug.replace(/[^a-z0-9]+/gi, "_")}` : wanted;
}

export const workspaceAdminRoutes = newRouter<Vars>()
  // --- Projects ------------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects-overview", {
      tags: ["workspace"],
      summary: "Get the Projects table for the workspace",
      guard,
      response: WorkspaceProjectsPage,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const projects = await projectRows(workspace.id);
      return c.json(
        WorkspaceProjectsPage.parse({
          projects,
          openIssues: projects.reduce((n, p) => n + p.openIssues, 0),
        }),
      );
    },
  )
  /** Slug uniqueness for the New project wizard: one indexed select, no page load. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/exists", {
      tags: ["workspace"],
      summary: "Check whether a project slug already exists",
      guard,
      responseDescription: "Whether the slug exists",
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const [p] = await getDb()
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(
          and(
            eq(schema.projects.workspaceId, workspace.id),
            eq(schema.projects.slug, c.req.param("project") as string),
          ),
        )
        .limit(1);
      return c.json({ exists: p !== undefined });
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/projects/:project/governance", {
      tags: ["workspace"],
      summary: "Get one project's governance (grants, owner team, pause/archive state)",
      guard,
      response: ProjectGovernance,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      return c.json(
        ProjectGovernance.parse(await governanceOf(workspace.id, c.req.param("project") as string)),
      );
    },
  )
  .openapi(
    defineRoute("put", "/api/workspaces/:workspace/projects/:project/governance", {
      tags: ["workspace"],
      summary: "Update one project's governance",
      guard: admin,
      body: GovernanceInput,
      response: ProjectGovernance,
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const input = GovernanceInput.parse(await c.req.json());
      const db = getDb();
      const [p] = await db
        .select()
        .from(schema.projects)
        .where(
          and(
            eq(schema.projects.workspaceId, workspace.id),
            eq(schema.projects.slug, c.req.param("project") as string),
          ),
        )
        .limit(1);
      if (!p) throw notFound("Project not found");
      await db
        .update(schema.projects)
        .set({
          ownerTeam: input.ownerTeamId,
          paused: input.paused,
          archived: input.archived,
          updatedAt: new Date(),
        })
        .where(eq(schema.projects.id, p.id));
      await db.delete(schema.projectGrants).where(eq(schema.projectGrants.projectId, p.id));
      if (input.grants.length)
        await db.insert(schema.projectGrants).values(
          input.grants.map((g) => ({
            workspaceId: workspace.id,
            projectId: p.id,
            userId: g.kind === "member" ? g.id : null,
            groupName: g.kind === "group" ? g.id : null,
            role: g.role,
          })),
        );
      await db.insert(schema.auditEvents).values({
        workspaceId: workspace.id,
        actorUserId: user.id,
        actorLabel: user.name,
        tag: "ACCESS",
        text: `Updated governance for ${p.slug}`,
        projectSlug: "workspace",
      });
      return c.json(ProjectGovernance.parse(await governanceOf(workspace.id, p.slug)));
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects-actions", {
      tags: ["workspace"],
      summary: "Pause, resume or delete a batch of projects",
      guard: admin,
      body: WorkspaceProjectsAction,
      responseDescription: "Acknowledged",
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const body = WorkspaceProjectsAction.parse(await c.req.json());
      const db = getDb();
      const where = and(
        eq(schema.projects.workspaceId, workspace.id),
        inArray(schema.projects.slug, body.ids),
      );
      if (body.action === "pause")
        await db.update(schema.projects).set({ paused: true }).where(where);
      if (body.action === "resume")
        await db.update(schema.projects).set({ paused: false }).where(where);
      if (body.action === "delete") await db.delete(schema.projects).where(where);
      return c.json({ ok: true });
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/projects", {
      tags: ["workspace"],
      summary: "Create a project",
      guard: admin,
      body: NewProjectInput,
      response: WorkspaceProject,
      status: 201,
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const input = NewProjectInput.parse(await c.req.json());
      await assertCanCreateProject(workspace, {
        repo: input.repo,
        // The CI environment comes with the project and is not one of the workspace's own.
        environments: input.environments.filter((e) => e.kind !== "ci").length,
      });
      const db = getDb();
      // A project always has an owner team; the workspace's default team when none was picked.
      const ownerTeam =
        input.ownerTeamId ||
        (
          await db
            .select({ slug: schema.teams.slug })
            .from(schema.teams)
            .where(eq(schema.teams.workspaceId, workspace.id))
            .orderBy(asc(schema.teams.createdAt))
            .limit(1)
        )[0]?.slug ||
        "";
      // A repository reached through a GitHub installation is proved reachable before the project
      // exists, so a typo or a repository outside the installation fails here, not at the first run.
      if (input.installationId !== null) {
        const [installation] = await db
          .select()
          .from(schema.githubInstallations)
          .where(
            and(
              eq(schema.githubInstallations.workspaceId, workspace.id),
              eq(schema.githubInstallations.installationId, input.installationId),
            ),
          )
          .limit(1);
        if (!installation)
          throw badRequest("That GitHub installation is not connected to this workspace.");
        if (installation.suspendedAt)
          throw badRequest(
            `The GitHub App is suspended on ${installation.accountLogin}. Restore it from that organization's settings.`,
          );
        const token = await installationToken(input.installationId);
        if (!(await repositoryReachable(token, input.repo)))
          throw badRequest(
            `${input.repo} is not reachable through the installation on ${installation.accountLogin}. Add it to the installation on GitHub and try again.`,
          );
      }
      // Every environment names a real connection this project may use; nothing falls back to
      // another warehouse.
      const conns = await db
        .select()
        .from(schema.connections)
        .where(
          and(
            eq(schema.connections.workspaceId, workspace.id),
            ne(schema.connections.secretArn, SAMPLE_SECRET),
          ),
        );
      const connFor = new Map<string, (typeof conns)[number]>();
      for (const e of input.environments) {
        const conn = conns.find((x) => x.slug === e.connectionId);
        if (!conn) throw badRequest(`Unknown connection "${e.connectionId}" for ${e.name}`);
        if (!connectionAllowedFor(conn, input.name))
          throw badRequest(`Connection ${conn.name} is not available to project ${input.name}`);
        connFor.set(e.connectionId, conn);
      }
      const [p] = await db
        .insert(schema.projects)
        .values({
          workspaceId: workspace.id,
          slug: input.name,
          name: input.name,
          description: "New project",
          repoFullName: input.repo,
          repoBranch: input.branch,
          repoSubdirectory: input.subdirectory,
          ownerTeam,
          installationId: input.installationId,
          // The first run's manifest fills this in; nothing is known about the repository yet.
          modelsCount: 0,
          paused: !(input.runNow && input.job),
          lastSyncedAt: new Date(),
        })
        .returning();
      if (!p) throw badRequest("Could not create project");
      const envInputs = await Promise.all(
        input.environments.map(async (e) => {
          if (e.kind !== "ci") return e;
          const conn = connFor.get(e.connectionId);
          if (!conn) return e;
          return { ...e, schema: await ciSchemaFor(workspace.id, p.slug, conn.id, e.schema) };
        }),
      );
      const envRows = await db
        .insert(schema.environments)
        .values(
          envInputs.map((e) => {
            const conn = connFor.get(e.connectionId);
            return {
              workspaceId: workspace.id,
              projectId: p.id,
              slug: e.kind === "production" ? "prod" : e.kind,
              name: e.name,
              kind: e.kind,
              connectionId: conn?.id as string,
              database: conn?.account.split(" · ")[1] ?? "",
              schema: e.schema,
              threads: e.threads,
              role: conn?.role ?? "",
              // Pull-request builds never feed lineage; everything the wizard creates otherwise does.
              contributesToLineage: e.kind !== "ci",
            };
          }),
        )
        .returning();
      if (input.job) {
        const expr = cronOf(input.job.trigger, input.job.cron);
        const nextAt = expr ? dueAt(expr, new Date()) : null;
        const prod = envRows.find((e) => e.kind === "production") ?? envRows[0];
        await db.insert(schema.jobs).values({
          workspaceId: workspace.id,
          projectId: p.id,
          environmentId: prod?.id as string,
          slug: `job_${input.job.name.replace(/[^a-z0-9]+/gi, "_")}`,
          name: input.job.name,
          commands: input.job.commands,
          trigger: input.job.trigger,
          cron: input.job.cron,
          notifyChannelIds: input.job.channelIds,
          generateDocs: input.docs,
          // A real timestamp; the label is formatted from it whenever it is read.
          nextRunAt: nextAt,
          nextRunLabel: nextAt ? nextRunLabel(nextAt) : "",
        });
      }
      await db.insert(schema.repositories).values({
        workspaceId: workspace.id,
        projectId: p.id,
        installation: `GitHub App installed on the workspace · this project uses ${input.repo}`,
        sha: "0000000",
        branches: [{ name: input.branch, note: "production" }],
      });
      await db.insert(schema.auditEvents).values({
        workspaceId: workspace.id,
        actorUserId: user.id,
        actorLabel: user.name,
        tag: "SETTINGS",
        text: `Created project ${input.name} from ${input.repo}`,
        projectSlug: input.name,
      });
      // Built from this request's own inserts: no workspace-wide re-read to return one row.
      return c.json(
        WorkspaceProject.parse({
          id: p.slug,
          slug: p.slug,
          name: p.name,
          description: p.description,
          health: p.paused ? "paused" : "healthy",
          lastRun: null,
          openIssues: 0,
          freshness: { fresh: 0, total: 0 },
          ownerTeamId: p.ownerTeam,
          jobs: input.job ? 1 : 0,
          models: p.modelsCount,
          repo: p.repoFullName,
          branch: p.repoBranch,
          subdirectory: p.repoSubdirectory,
          version: asDbtLine(p.dbtVersion),
          environments: envRows.map((e) => ({
            name: e.name,
            connectionId: conns.find((x) => x.id === e.connectionId)?.slug ?? "",
          })),
          paused: p.paused,
          archived: p.archived,
        }),
        201,
      );
    },
  )

  // --- Connections ---------------------------------------------------------
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/connections", {
      tags: ["workspace"],
      summary: "Create a connection",
      guard: admin,
      body: ConnectionInput,
      response: ConnectionDetail,
      status: 201,
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const input = ConnectionInput.parse(await c.req.json());
      const db = getDb();
      const slug = input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const missing = missingRequiredDetails(input.details);
      if (missing.length) throw badRequest(`Missing ${missing.join(", ")}`);
      const cols = summaryColumns(input.details);
      const secrets = input.secrets ? pickSecrets(input.details.type, input.secrets) : {};
      const hasSecrets = Object.keys(secrets).length > 0;
      const secretArn = hasSecrets
        ? await replaceSecret(workspace.id, "connection", null, secrets)
        : newSecretRef(workspace.id, "connection");
      const [cn] = await db
        .insert(schema.connections)
        .values({
          workspaceId: workspace.id,
          slug,
          name: input.name,
          type: input.details.type,
          details: input.details,
          ...cols,
          region: "",
          secretArn,
          credentialsSetAt: hasSecrets ? new Date() : null,
          credentialsSetBy: hasSecrets ? user.name : null,
          ownerTeam: input.ownerTeam,
          allowedProjectIds: input.allowedProjects,
          allowed: input.allowedProjects
            ? `allowed: ${input.allowedProjects.length} projects`
            : "allowed: all projects",
        })
        .returning();
      if (!cn) throw badRequest("Could not create connection");
      await db.insert(schema.auditEvents).values({
        workspaceId: workspace.id,
        actorUserId: user.id,
        actorLabel: user.name,
        tag: "CONNECTION",
        text: `Created connection ${cn.name}`,
        projectSlug: "workspace",
      });
      return c.json(ConnectionDetail.parse(await connectionDetail(workspace.id, cn.slug)), 201);
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/connections/:id", {
      tags: ["workspace"],
      summary: "Get one connection's detail",
      guard,
      response: ConnectionDetail,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      return c.json(
        ConnectionDetail.parse(await connectionDetail(workspace.id, c.req.param("id") as string)),
      );
    },
  )

  .openapi(
    defineRoute("put", "/api/workspaces/:workspace/connections/:id", {
      tags: ["workspace"],
      summary: "Update one connection",
      guard: admin,
      body: ConnectionUpdate,
      response: ConnectionDetail,
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const input = ConnectionUpdate.parse(await c.req.json());
      const db = getDb();
      const cn = await loadConnection(workspace.id, c.req.param("id") as string);
      refuseSample(cn, "edited");
      if (input.details && input.details.type !== cn.type)
        throw badRequest("A connection's warehouse type cannot change; create a new connection");
      if (input.details) {
        const missing = missingRequiredDetails(input.details);
        if (missing.length) throw badRequest(`Missing ${missing.join(", ")}`);
      }
      const patch: Partial<typeof schema.connections.$inferInsert> = { updatedAt: new Date() };
      if (input.name !== undefined) patch.name = input.name;
      if (input.ownerTeam !== undefined) patch.ownerTeam = input.ownerTeam;
      if (input.allowedProjects !== undefined) {
        patch.allowedProjectIds = input.allowedProjects;
        patch.allowed = input.allowedProjects
          ? `allowed: ${input.allowedProjects.length} projects`
          : "allowed: all projects";
      }
      if (input.details)
        Object.assign(patch, { details: input.details }, summaryColumns(input.details));
      const secrets = input.secrets ? pickSecrets(cn.type, input.secrets) : {};
      // A local DuckDB file has no credentials to store.
      if (Object.keys(secrets).length && cn.secretArn !== "local://duckdb") {
        // Blank fields keep their stored value: merge over the existing secret.
        const existing = (await resolveSecret(cn.secretArn).catch(() => null)) ?? {};
        patch.secretArn = await replaceSecret(workspace.id, "connection", cn.secretArn, {
          ...existing,
          ...secrets,
        });
        patch.credentialsSetAt = new Date();
        patch.credentialsSetBy = user.name;
        await db.insert(schema.auditEvents).values({
          workspaceId: workspace.id,
          actorUserId: user.id,
          actorLabel: user.name,
          tag: "CONNECTION",
          text: `Updated credentials for connection ${cn.name}`,
          projectSlug: "workspace",
        });
      }
      await db.update(schema.connections).set(patch).where(eq(schema.connections.id, cn.id));
      return c.json(ConnectionDetail.parse(await connectionDetail(workspace.id, cn.slug)));
    },
  )

  /** Queues a real `dbt debug` on a runner; poll GET …/test for the outcome. */
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/connections/:id/test", {
      tags: ["workspace"],
      summary: "Queue a connection test",
      guard: admin,
      response: ConnectionTest,
      status: 202,
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const cn = await loadConnection(workspace.id, c.req.param("id") as string);
      refuseSample(cn, "tested");
      const test = await queueConnectionTest(cn, user.name);
      return c.json(ConnectionTest.parse(test), 202);
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/connections/:id/test", {
      tags: ["workspace"],
      summary: "Get the most recent connection test outcome",
      guard,
      response: ConnectionTest.nullable(),
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const cn = await loadConnection(workspace.id, c.req.param("id") as string);
      const [t] = await getDb()
        .select()
        .from(schema.connectionTests)
        .where(eq(schema.connectionTests.connectionId, cn.id))
        .orderBy(desc(schema.connectionTests.createdAt))
        .limit(1);
      return c.json(t ? ConnectionTest.parse(toConnectionTest(t)) : null);
    },
  )

  /** Bulk test. `ids` is required by the contract, so this never fans out over the workspace. */
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/connections/actions", {
      tags: ["workspace"],
      summary: "Queue connection tests for a batch of connections",
      guard: admin,
      body: ConnectionsAction,
      responseDescription: "Acknowledged, with the count tested",
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const body = ConnectionsAction.parse(await c.req.json());
      const targets = await getDb()
        .select()
        .from(schema.connections)
        .where(
          and(
            eq(schema.connections.workspaceId, workspace.id),
            inArray(schema.connections.slug, body.ids),
            ne(schema.connections.secretArn, SAMPLE_SECRET),
          ),
        );
      for (const cn of targets) await queueConnectionTest(cn, user.name);
      return c.json({ ok: true, tested: targets.length });
    },
  )
  /** Header + tab counts only. Each tab below fetches its own rows. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/members-page", {
      tags: ["workspace"],
      summary: "Get the Members page header counts",
      guard,
      response: MembersOverview,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const db = getDb();
      const [counts, [firstGroup]] = await Promise.all([
        db.execute<{
          people: number;
          groups: number;
          service_accounts: number;
          requests: number;
          invites: number;
        }>(sql`
        select (select count(*) from memberships
                 where workspace_id = ${workspace.id} and role <> 'service')::int as people,
               (select count(*) from groups where workspace_id = ${workspace.id})::int as groups,
               (select count(*) from service_accounts
                 where workspace_id = ${workspace.id})::int as service_accounts,
               (select count(*) from access_requests
                 where workspace_id = ${workspace.id})::int as requests,
               (select count(*) from invites
                 where workspace_id = ${workspace.id} and accepted_at is null
                   and declined_at is null and expires_at > now())::int as invites`),
        db
          .select({ syncedAt: schema.groups.syncedAt })
          .from(schema.groups)
          .where(eq(schema.groups.workspaceId, workspace.id))
          .orderBy(asc(schema.groups.createdAt))
          .limit(1),
      ]);
      const n = counts.rows[0];
      return c.json(
        MembersOverview.parse({
          counts: {
            people: n?.people ?? 0,
            groups: n?.groups ?? 0,
            serviceAccounts: n?.service_accounts ?? 0,
            requests: n?.requests ?? 0,
            roles: ROLE_IDS.length,
          },
          pendingInvites: n?.invites ?? 0,
          scimSync: ago(firstGroup?.syncedAt),
        }),
      );
    },
  )
  /** Paged, filtered People tab. Filters run in SQL; grants come from one join. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/members-page/people", {
      tags: ["workspace"],
      summary: "Get a paged, filtered page of workspace members",
      guard,
      // Not wired as `query`: `q`/`role`/`status`/`limit`/`offset` are read individually off raw
      // `c.req.query(...)`, not a single query contract.
      response: MembersPeoplePage,
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const db = getDb();
      const q = (c.req.query("q") ?? "").trim();
      const role = c.req.query("role");
      const status = c.req.query("status") ?? "active";
      const limit = Math.min(Number(c.req.query("limit") ?? 25) || 25, 200);
      const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
      const filters = [
        eq(schema.memberships.workspaceId, workspace.id),
        ne(schema.memberships.role, "service"),
      ];
      if (role && role !== "all" && role !== "service")
        filters.push(eq(schema.memberships.role, role as "owner" | "admin" | "member"));
      if (status === "active") filters.push(isNull(schema.memberships.deprovisionedAt));
      if (status === "deprovisioned") filters.push(isNotNull(schema.memberships.deprovisionedAt));
      if (q)
        filters.push(
          or(ilike(schema.users.name, `%${q}%`), ilike(schema.users.email, `%${q}%`)) ?? sql`true`,
        );
      const where = and(...filters);
      const [rows, [total]] = await Promise.all([
        db
          .select({ m: schema.memberships, u: schema.users })
          .from(schema.memberships)
          .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
          .where(where)
          .orderBy(asc(schema.users.name))
          .limit(limit)
          .offset(offset),
        db
          .select({ n: count() })
          .from(schema.memberships)
          .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
          .where(where),
      ]);
      const ids = rows.map((r) => r.u.id);
      const grants = ids.length
        ? await db
            .select({
              userId: schema.projectGrants.userId,
              role: schema.projectGrants.role,
              project: schema.projects.slug,
            })
            .from(schema.projectGrants)
            .innerJoin(schema.projects, eq(schema.projects.id, schema.projectGrants.projectId))
            .where(
              and(
                eq(schema.projectGrants.workspaceId, workspace.id),
                inArray(schema.projectGrants.userId, ids),
              ),
            )
        : [];
      return c.json(
        MembersPeoplePage.parse({
          members: rows.map(({ m, u }) =>
            toWorkspaceMember(
              m,
              u,
              grants
                .filter((g) => g.userId === u.id)
                .map((g) => ({ project: g.project, role: g.role })),
              u.id === user.id,
            ),
          ),
          total: total?.n ?? 0,
        }),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/members-page/groups", {
      tags: ["workspace"],
      summary: "List the workspace's groups",
      guard,
      response: z.array(WorkspaceGroup),
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const rows = await getDb()
        .select()
        .from(schema.groups)
        .where(eq(schema.groups.workspaceId, workspace.id))
        .orderBy(asc(schema.groups.createdAt));
      return c.json(
        z.array(WorkspaceGroup).parse(
          rows.map((g) => ({
            id: g.name,
            name: g.name,
            oktaId: g.oktaId,
            synced: ago(g.syncedAt),
            people: g.people,
            mappings: g.mappings,
          })),
        ),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/members-page/service-accounts", {
      tags: ["workspace"],
      summary: "List the workspace's service accounts",
      guard,
      response: z.array(ServiceAccount),
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const rows = await getDb()
        .select()
        .from(schema.serviceAccounts)
        .where(eq(schema.serviceAccounts.workspaceId, workspace.id))
        .orderBy(asc(schema.serviceAccounts.createdAt));
      return c.json(
        z.array(ServiceAccount).parse(
          rows.map((a) => ({
            id: a.slug,
            name: a.name,
            description: a.description,
            owner: a.owner,
            tokens: a.tokens,
            scopes: a.scopes,
            lastUsed: ago(a.lastUsedAt),
            enabled: a.enabled,
          })),
        ),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/members-page/requests", {
      tags: ["workspace"],
      summary: "List the workspace's pending access requests",
      guard,
      response: z.array(AccessRequest),
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const rows = await getDb()
        .select()
        .from(schema.accessRequests)
        .where(eq(schema.accessRequests.workspaceId, workspace.id))
        .orderBy(desc(schema.accessRequests.createdAt));
      return c.json(
        z.array(AccessRequest).parse(
          rows.map((r) => ({
            id: r.id,
            requester: r.requester,
            email: r.email,
            team: r.team,
            project: r.projectSlug,
            role: r.role,
            reason: r.reason,
            when: ago(r.createdAt),
            external: r.external,
          })),
        ),
      );
    },
  )
  /** Built-in roles with `assigned` counted in SQL. There are no custom roles to invent. */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/members-page/roles", {
      tags: ["workspace"],
      summary: "List the workspace's built-in roles and assignment counts",
      guard,
      response: z.array(RoleDefinition),
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const { rows } = await getDb().execute<{
        owner: number;
        admin: number;
        developer: number;
        viewer: number;
      }>(sql`
      select (select count(*) from memberships
               where workspace_id = ${workspace.id} and role = 'owner')::int as owner,
             (select count(*) from memberships
               where workspace_id = ${workspace.id} and role = 'admin')::int as admin,
             (select count(*) from project_grants
               where workspace_id = ${workspace.id} and role = 'developer')::int as developer,
             (select count(*) from project_grants
               where workspace_id = ${workspace.id} and role = 'viewer')::int as viewer`);
      const n = rows[0] ?? { owner: 0, admin: 0, developer: 0, viewer: 0 };
      return c.json(
        z.array(RoleDefinition).parse([
          {
            id: "owner",
            name: "Owner",
            custom: false,
            scope: "Workspace",
            permissions: ["*"],
            assigned: n.owner,
          },
          {
            id: "admin",
            name: "Admin",
            custom: false,
            scope: "Workspace",
            permissions: ["projects:*", "connections:*", "members:*", "channels:*"],
            assigned: n.admin,
          },
          {
            id: "developer",
            name: "Developer",
            custom: false,
            scope: "Project",
            permissions: ["runs:write", "jobs:write", "tests:write", "logs:read"],
            assigned: n.developer,
          },
          {
            id: "viewer",
            name: "Viewer",
            custom: false,
            scope: "Project",
            permissions: ["runs:read", "issues:read", "lineage:read"],
            assigned: n.viewer,
          },
        ]),
      );
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/members/actions", {
      tags: ["workspace"],
      summary: "Apply a member/group/service-account/invite/access-request action",
      guard: admin,
      body: MembersAction,
      responseDescription: "Acknowledged",
    }),
    async (c) => {
      const { workspace, user, membership } = c.get("tenant");
      const body = MembersAction.parse(await c.req.json());
      const db = getDb();
      const ids = body.ids ?? [];
      const projectBySlug = async (slug?: string) =>
        slug
          ? (
              await db
                .select()
                .from(schema.projects)
                .where(
                  and(
                    eq(schema.projects.workspaceId, workspace.id),
                    eq(schema.projects.slug, slug),
                  ),
                )
                .limit(1)
            )[0]
          : undefined;
      /**
       * Before members are demoted or deactivated: only an owner may touch an owner, and at least
       * one active owner must remain. The workspace row is locked first, so two owners demoting
       * each other at the same moment are applied one after the other and the second is refused.
       */
      const guardOwners = async (affected: string[]) => {
        const targets = affected.length ? affected : [user.id];
        await db
          .select({ id: schema.workspaces.id })
          .from(schema.workspaces)
          .where(eq(schema.workspaces.id, workspace.id))
          .for("update");
        const activeOwners = and(
          eq(schema.memberships.workspaceId, workspace.id),
          eq(schema.memberships.role, "owner"),
          isNull(schema.memberships.deprovisionedAt),
        );
        const [owners] = await db
          .select({ n: count() })
          .from(schema.memberships)
          .where(activeOwners);
        const [hit] = await db
          .select({ n: count() })
          .from(schema.memberships)
          .where(and(activeOwners, inArray(schema.memberships.userId, targets)));
        if ((hit?.n ?? 0) === 0) return;
        requireOwner(membership, "Only an owner can change or deactivate an owner");
        if ((owners?.n ?? 0) - (hit?.n ?? 0) < 1)
          throw conflict(
            "A workspace must keep at least one owner. Promote someone else to owner first.",
          );
      };
      switch (body.action) {
        case "set_role": {
          const role = body.role;
          if (role !== "owner" && role !== "admin" && role !== "member") break;
          // Who may hold the owner role is an owner's decision, not an admin's: promoting anyone to
          // owner, and demoting anyone who is one, needs the owner role itself.
          if (role === "owner")
            requireOwner(membership, "Only an owner can promote someone to owner");
          if (role !== "owner") await guardOwners(ids);
          for (const id of ids)
            if (id !== user.id)
              await db
                .update(schema.memberships)
                .set({ role })
                .where(
                  and(
                    eq(schema.memberships.workspaceId, workspace.id),
                    eq(schema.memberships.userId, id),
                  ),
                );
          break;
        }
        case "deactivate":
          await guardOwners(ids.filter((id) => id !== user.id));
          for (const id of ids)
            if (id !== user.id)
              await db
                .update(schema.memberships)
                .set({ deprovisionedAt: new Date() })
                .where(
                  and(
                    eq(schema.memberships.workspaceId, workspace.id),
                    eq(schema.memberships.userId, id),
                  ),
                );
          break;
        case "reactivate":
          for (const id of ids)
            await db
              .update(schema.memberships)
              .set({ deprovisionedAt: null })
              .where(
                and(
                  eq(schema.memberships.workspaceId, workspace.id),
                  eq(schema.memberships.userId, id),
                ),
              );
          break;
        case "grant": {
          const p = await projectBySlug(body.project);
          if (!p) break;
          for (const id of ids) {
            await db
              .delete(schema.projectGrants)
              .where(
                and(eq(schema.projectGrants.projectId, p.id), eq(schema.projectGrants.userId, id)),
              );
            await db.insert(schema.projectGrants).values({
              workspaceId: workspace.id,
              projectId: p.id,
              userId: id,
              role: (body.role as "admin" | "developer" | "viewer") ?? "viewer",
            });
          }
          break;
        }
        case "revoke_grant": {
          const p = await projectBySlug(body.project);
          if (p)
            for (const id of ids)
              await db
                .delete(schema.projectGrants)
                .where(
                  and(
                    eq(schema.projectGrants.projectId, p.id),
                    eq(schema.projectGrants.userId, id),
                  ),
                );
          break;
        }
        case "approve":
        case "deny": {
          const [r] = await db
            .select()
            .from(schema.accessRequests)
            .where(
              and(
                eq(schema.accessRequests.workspaceId, workspace.id),
                eq(schema.accessRequests.id, body.requestId ?? ""),
              ),
            )
            .limit(1);
          if (!r) break;
          if (body.action === "approve") {
            const role = (body.role as "admin" | "developer" | "viewer") ?? r.role;
            let [u] = await db
              .select()
              .from(schema.users)
              .where(eq(schema.users.email, r.email))
              .limit(1);
            if (!u)
              [u] = await db
                .insert(schema.users)
                .values({ email: r.email, name: r.requester })
                .returning();
            if (u) {
              await db
                .insert(schema.memberships)
                .values({
                  workspaceId: workspace.id,
                  userId: u.id,
                  role: "member",
                  identity: r.external ? "local" : "okta",
                  mfa: !r.external,
                  lastActiveAt: new Date(),
                })
                .onConflictDoNothing();
              const p = await projectBySlug(r.projectSlug);
              if (p)
                await db
                  .insert(schema.projectGrants)
                  .values({ workspaceId: workspace.id, projectId: p.id, userId: u.id, role });
              await db.insert(schema.auditEvents).values({
                workspaceId: workspace.id,
                actorUserId: user.id,
                actorLabel: user.name,
                tag: "ACCESS",
                text: `Approved ${r.requester} as ${role} on ${r.projectSlug}`,
                projectSlug: "workspace",
              });
            }
          }
          await db
            .delete(schema.accessRequests)
            .where(
              and(
                eq(schema.accessRequests.workspaceId, workspace.id),
                eq(schema.accessRequests.id, r.id),
              ),
            );
          break;
        }
        case "invite": {
          // An invitation that lands as owner is an owner promotion by another route.
          if (body.role === "owner")
            requireOwner(membership, "Only an owner can invite someone as an owner");
          const p = await projectBySlug(body.project);
          // The dialog picks a workspace role; a workspace admin lands as project admin, anyone
          // else as developer on the project they were invited into.
          const grantRole = body.role === "admin" || body.role === "owner" ? "admin" : "developer";
          // The token is what /invite/<token> opens; the grant carries the project the
          // inviter picked, so accepting reproduces the access shown in this dialog.
          for (const email of body.emails ?? [])
            await db.insert(schema.invites).values({
              workspaceId: workspace.id,
              projectId: p?.id ?? null,
              email,
              role: body.role ?? "member",
              token: newInviteToken(),
              invitedBy: user.id,
              grants: p ? [{ projectId: p.id, role: grantRole as "admin" | "developer" }] : [],
            });
          await db.insert(schema.auditEvents).values({
            workspaceId: workspace.id,
            actorUserId: user.id,
            actorLabel: user.name,
            tag: "ACCESS",
            text: `Invited ${(body.emails ?? []).join(", ")}`,
            projectSlug: "workspace",
          });
          break;
        }
        case "add_mapping":
        case "remove_mapping": {
          const [g] = await db
            .select()
            .from(schema.groups)
            .where(
              and(
                eq(schema.groups.workspaceId, workspace.id),
                eq(schema.groups.name, body.groupId ?? ""),
              ),
            )
            .limit(1);
          if (!g || !body.project) break;
          const mappings =
            body.action === "add_mapping"
              ? [
                  ...g.mappings,
                  {
                    project: body.project,
                    role: (body.role as "admin" | "developer" | "viewer") ?? "viewer",
                  },
                ]
              : g.mappings.filter((m) => m.project !== body.project);
          await db.update(schema.groups).set({ mappings }).where(eq(schema.groups.id, g.id));
          if (body.project !== ALL_PROJECTS) {
            const p = await projectBySlug(body.project);
            if (p) {
              await db
                .delete(schema.projectGrants)
                .where(
                  and(
                    eq(schema.projectGrants.projectId, p.id),
                    eq(schema.projectGrants.groupName, g.name),
                  ),
                );
              if (body.action === "add_mapping")
                await db.insert(schema.projectGrants).values({
                  workspaceId: workspace.id,
                  projectId: p.id,
                  groupName: g.name,
                  role: (body.role as "admin" | "developer" | "viewer") ?? "viewer",
                });
            }
          }
          break;
        }
        case "toggle_sa": {
          const [sa] = await db
            .select()
            .from(schema.serviceAccounts)
            .where(
              and(
                eq(schema.serviceAccounts.workspaceId, workspace.id),
                eq(schema.serviceAccounts.slug, body.saId ?? ""),
              ),
            )
            .limit(1);
          if (sa)
            await db
              .update(schema.serviceAccounts)
              .set({ enabled: !sa.enabled })
              .where(eq(schema.serviceAccounts.id, sa.id));
          break;
        }
        case "sync":
          await db
            .update(schema.groups)
            .set({ syncedAt: new Date() })
            .where(eq(schema.groups.workspaceId, workspace.id));
          break;
      }
      return c.json({ ok: true });
    },
  )

  // --- Channels ------------------------------------------------------------
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/channels-page", {
      tags: ["workspace"],
      summary: "Get the Channels page (channels with rule counts)",
      guard,
      response: z.array(WorkspaceChannel),
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const db = getDb();
      // Rule counts come from one `GROUP BY` over the unnested channel ids, not a filter per channel.
      const [rows, ruleCounts] = await Promise.all([
        db
          .select()
          .from(schema.channels)
          .where(eq(schema.channels.workspaceId, workspace.id))
          .orderBy(asc(schema.channels.createdAt)),
        db.execute<{ channel_id: string; rules: number }>(sql`
        select ch.value #>> '{}' as channel_id, count(*)::int as rules
          from alert_rules r, jsonb_array_elements(r.channel_ids) ch
         where r.workspace_id = ${workspace.id}
         group by 1`),
      ]);
      const byChannel = new Map(ruleCounts.rows.map((r) => [r.channel_id, r.rules]));
      return c.json(
        rows.map((ch) =>
          WorkspaceChannel.parse({
            id: ch.slug,
            name: ch.name,
            kind: ch.kind,
            target: ch.target,
            ownerTeam: ch.ownerTeam,
            allowed: ch.allowed,
            rules: byChannel.get(ch.slug) ?? 0,
          }),
        ),
      );
    },
  )
  /**
   * The credential (Slack webhook URL, PagerDuty routing key, webhook bearer token) is stored in
   * the secret store under `secret_arn`, never on the row and never in the response; `deliver()`
   * reads it back through the same helper.
   */
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/channels", {
      tags: ["workspace"],
      summary: "Create an alert channel",
      guard: admin,
      body: ChannelInput,
      response: Channel,
      status: 201,
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const input = ChannelInput.parse(await c.req.json());
      const slug = `ch_${Date.now().toString(36)}`;
      const secrets = channelSecrets(input.kind, input.secret);
      const hasSecret = Object.keys(secrets).length > 0;
      const secretArn = hasSecret
        ? await replaceSecret(workspace.id, "channel", null, secrets)
        : newSecretRef(workspace.id, "channel");
      const [ch] = await getDb()
        .insert(schema.channels)
        .values({
          workspaceId: workspace.id,
          slug,
          name: input.name,
          kind: input.kind,
          target: input.target,
          secretArn,
          ownerTeam: "data-platform",
        })
        .returning();
      if (!ch) throw badRequest("Could not create channel");
      await getDb()
        .insert(schema.auditEvents)
        .values({
          workspaceId: workspace.id,
          actorUserId: user.id,
          actorLabel: user.name,
          tag: "CHANNEL",
          text: hasSecret
            ? `Created channel ${ch.name} with a credential`
            : `Created channel ${ch.name}`,
          projectSlug: "workspace",
        });
      return c.json(
        Channel.parse({ id: ch.slug, name: ch.name, kind: ch.kind, target: ch.target }),
        201,
      );
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/channels/actions", {
      tags: ["workspace"],
      summary: "Apply a channel action (remove)",
      guard: admin,
      body: ChannelsAction,
      responseDescription: "Acknowledged",
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const body = ChannelsAction.parse(await c.req.json());
      if (body.action === "remove" && body.id)
        await getDb()
          .delete(schema.channels)
          .where(
            and(eq(schema.channels.workspaceId, workspace.id), eq(schema.channels.slug, body.id)),
          );
      return c.json({ ok: true });
    },
  )

  // --- Billing / audit / settings ------------------------------------------
  /**
   * The single owner of seat numbers. Everything a billing provider would supply (credits, runs
   * included, invoices, budgets) is absent until one exists rather than invented here.
   */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/billing", {
      tags: ["workspace", "billing"],
      summary: "Get the workspace's billing page",
      guard,
      response: BillingPage,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const { rows } = await getDb().execute<{
        seats_used: number;
        projects: number;
        runs_30d: number;
      }>(sql`
      select (select count(*) from memberships
               where workspace_id = ${workspace.id}
                 and role <> 'service' and deprovisioned_at is null)::int as seats_used,
             (select count(*) from projects where workspace_id = ${workspace.id})::int as projects,
             (select count(*) from runs
               where workspace_id = ${workspace.id}
                 and coalesce(started_at, created_at) > now() - interval '30 days')::int as runs_30d`);
      const n = rows[0] ?? { seats_used: 0, projects: 0, runs_30d: 0 };
      const usage = await planOf(workspace);
      return c.json(
        BillingPage.parse({
          plan: usage.plan === "trial" ? "Trial" : "Team plan",
          seats: { used: n.seats_used, total: SEAT_LIMIT },
          projects: n.projects,
          runs30d: n.runs_30d,
          usage,
        }),
      );
    },
  )
  /**
   * Server-paged, server-filtered audit log. `tag` and `range` run in SQL; `q` matches
   * actor, action text and project — the same combined search the page used to run client-side.
   * Streams are unpaged: they back the SIEM card below the table, not the table itself.
   */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/audit", {
      tags: ["workspace"],
      summary: "Get a server-paged, server-filtered page of the audit log",
      guard,
      // Not wired as `query`: the raw query strings are transformed (page/pageSize to numbers)
      // before `AuditQuery.parse(...)`, so validating the raw query against the contract directly
      // would reject valid requests.
      response: AuditPage,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const db = getDb();
      const raw = c.req.query();
      const q = AuditQuery.parse({
        ...raw,
        page: raw.page ? Number(raw.page) : undefined,
        pageSize: raw.pageSize ? Number(raw.pageSize) : undefined,
      });
      const since = new Date(Date.now() - auditRangeDays[q.range] * 86_400_000);
      const needle = q.q.trim();
      const conditions = [
        eq(schema.auditEvents.workspaceId, workspace.id),
        sql`${schema.auditEvents.createdAt} >= ${since}`,
      ];
      if (q.tag !== "all") conditions.push(eq(schema.auditEvents.tag, q.tag));
      if (needle)
        conditions.push(
          sql`(${schema.auditEvents.actorLabel} ilike ${`%${needle}%`}
          or ${schema.auditEvents.text} ilike ${`%${needle}%`}
          or ${schema.auditEvents.projectSlug} ilike ${`%${needle}%`})`,
        );
      const filtered = and(...conditions);
      const [events, [totalRow], settings] = await Promise.all([
        db
          .select()
          .from(schema.auditEvents)
          .where(filtered)
          .orderBy(desc(schema.auditEvents.createdAt))
          .limit(q.pageSize)
          .offset((q.page - 1) * q.pageSize),
        db.select({ total: sql<number>`count(*)::int` }).from(schema.auditEvents).where(filtered),
        db
          .select()
          .from(schema.workspaceSettings)
          .where(eq(schema.workspaceSettings.workspaceId, workspace.id))
          .limit(1),
      ]);
      return c.json(
        AuditPage.parse({
          events: events.map((e) => ({
            id: e.id,
            when: ago(e.createdAt),
            actor: e.actorLabel,
            initials: e.actorUserId ? initialsOf(e.actorLabel) : null,
            tag: e.tag,
            text: e.text,
            project: e.projectSlug,
            source: e.source,
            ageDays: (Date.now() - e.createdAt.getTime()) / 86_400_000,
          })),
          total: totalRow?.total ?? 0,
          page: q.page,
          pageSize: q.pageSize,
          streams: settings[0]?.streams ?? [],
        }),
      );
    },
  )
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/settings", {
      tags: ["workspace"],
      summary: "Get the workspace's settings page",
      guard,
      response: WorkspaceSettingsPage,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const db = getDb();
      const [settings, tokens, projects] = await Promise.all([
        db
          .select()
          .from(schema.workspaceSettings)
          .where(eq(schema.workspaceSettings.workspaceId, workspace.id))
          .limit(1)
          .then((r) => r[0]),
        db
          .select()
          .from(schema.apiTokens)
          .where(
            and(
              eq(schema.apiTokens.workspaceId, workspace.id),
              eq(schema.apiTokens.scope, "workspace:admin"),
            ),
          )
          .union(
            db
              .select()
              .from(schema.apiTokens)
              .where(
                and(
                  eq(schema.apiTokens.workspaceId, workspace.id),
                  eq(schema.apiTokens.scope, "projects:read"),
                ),
              ),
          ),
        db.select().from(schema.projects).where(eq(schema.projects.workspaceId, workspace.id)),
      ]);
      if (!settings) throw notFound("Workspace settings missing");
      return c.json(
        WorkspaceSettingsPage.parse({
          general: {
            name: workspace.name,
            slug: workspace.slug,
            region: workspace.region,
            dbtVersion: asDbtLine(workspace.defaultDbtVersion),
          },
          sso: settings.sso,
          security: settings.security,
          tokens: tokens
            .filter((t) => t.projectId === null)
            .map((t) => ({
              id: t.id,
              name: t.name,
              prefix: t.prefix,
              scope: t.scope,
              lastUsed: ago(t.lastUsedAt),
            })),
          projectsCount: projects.length,
        }),
      );
    },
  )
  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/settings/actions", {
      tags: ["workspace"],
      summary: "Apply a workspace settings action",
      guard: admin,
      body: WorkspaceSettingsAction,
      // Not wired as `response`: `create_token` returns `{ ok: true, token }` early while every
      // other action falls through to `{ ok: true }` — two different shapes, no single contract.
      responseDescription: "Acknowledged (a new token's plaintext value for create_token)",
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const body = WorkspaceSettingsAction.parse(await c.req.json());
      const db = getDb();
      const [settings] = await db
        .select()
        .from(schema.workspaceSettings)
        .where(eq(schema.workspaceSettings.workspaceId, workspace.id))
        .limit(1);
      if (!settings) throw notFound("Workspace settings missing");
      switch (body.action) {
        case "save_general":
          if (body.general)
            await db
              .update(schema.workspaces)
              .set({
                name: body.general.name,
                slug: body.general.slug,
                region: body.general.region,
                defaultDbtVersion: body.general.dbtVersion,
                updatedAt: new Date(),
              })
              .where(eq(schema.workspaces.id, workspace.id));
          break;
        case "set_sso":
          if (body.key && typeof body.value === "boolean")
            await db
              .update(schema.workspaceSettings)
              .set({ sso: { ...settings.sso, [body.key]: body.value } })
              .where(eq(schema.workspaceSettings.workspaceId, workspace.id));
          break;
        case "set_security":
          if (body.key !== undefined)
            await db
              .update(schema.workspaceSettings)
              .set({ security: { ...settings.security, [body.key]: body.value } })
              .where(eq(schema.workspaceSettings.workspaceId, workspace.id));
          break;
        case "create_token":
          // Tokens would be shown once but could never authenticate: no request path reads them
          // yet. Refuse until token authentication ships (ROADMAP, milestone 7).
          throw notImplemented(
            "API tokens are not available yet. They are planned; see the roadmap.",
          );
        case "revoke_token":
          if (body.tokenId)
            await db
              .delete(schema.apiTokens)
              .where(
                and(
                  eq(schema.apiTokens.workspaceId, workspace.id),
                  eq(schema.apiTokens.id, body.tokenId),
                ),
              );
          break;
        case "toggle_stream":
          await db
            .update(schema.workspaceSettings)
            .set({
              streams: settings.streams.map((s) =>
                s.id === body.key ? { ...s, enabled: !s.enabled } : s,
              ),
            })
            .where(eq(schema.workspaceSettings.workspaceId, workspace.id));
          break;
      }
      return c.json({ ok: true });
    },
  );
