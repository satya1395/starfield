import {
  Channel,
  ConnectionPick,
  ConnectionsPage,
  ConnectionsQuery,
  ConnectionTestStatus,
  Me,
  Notification,
  ProjectSummary,
  Team,
  WorkspaceMember,
} from "@starfield/contracts";
import { and, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db";
import { type AppContext, initialsOf, requireUser, requireWorkspace } from "../lib/context";
import { defineRoute, newRouter } from "../lib/openapi";
import { SAMPLE_SECRET } from "../lib/plan";
import { ago } from "../lib/time";
import { toConnectionSummary, toProjectSummary, toWorkspaceMember } from "./mappers";

type Vars = AppContext["var"];
type ConnectionRow = typeof schema.connections.$inferSelect;

const guard = [requireUser, requireWorkspace] as const;

/** `POST .../notifications/read`: mark all or specific notification ids read. */
const NotificationsReadInput = z.object({ ids: z.union([z.literal("all"), z.array(z.string())]) });

/** Latest run per project, one aggregate query. */
async function latestRunsByProject(workspaceId: string) {
  const rows = await getDb()
    .selectDistinctOn([schema.runs.projectId])
    .from(schema.runs)
    .where(eq(schema.runs.workspaceId, workspaceId))
    .orderBy(schema.runs.projectId, desc(schema.runs.startedAt), desc(schema.runs.createdAt));
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) latest.set(r.projectId, r);
  return latest;
}

/** Open issue count per project, one aggregate query. */
async function openIssuesByProject(workspaceId: string) {
  const rows = await getDb()
    .select({ projectId: schema.issues.projectId, n: count() })
    .from(schema.issues)
    .where(and(eq(schema.issues.workspaceId, workspaceId), eq(schema.issues.status, "open")))
    .groupBy(schema.issues.projectId);
  return new Map(rows.map((r) => [r.projectId, r.n]));
}

export const workspaceRoutes = newRouter<Vars>()
  .openapi(
    defineRoute("get", "/api/me", {
      tags: ["workspace"],
      summary: "Get the current user and their workspaces",
      guard: requireUser,
      response: Me,
    }),
    async (c) => {
      const user = c.get("user");
      const rows = await getDb()
        .select({ ws: schema.workspaces, m: schema.memberships })
        .from(schema.memberships)
        .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
        .where(eq(schema.memberships.userId, user.id));
      return c.json(
        Me.parse({
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            initials: initialsOf(user.name),
          },
          workspaces: rows.map(({ ws, m }) => ({
            id: ws.slug,
            slug: ws.slug,
            name: ws.name,
            role: m.role,
          })),
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace", {
      tags: ["workspace"],
      summary: "Get the workspace and its project summaries",
      guard,
      // Not wired as `response`: only the `projects` field is parsed through a contract, not the
      // whole `{ workspace, projects }` object.
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const db = getDb();
      const projects = await db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.workspaceId, workspace.id))
        .orderBy(schema.projects.createdAt);
      const [latest, openIssues] = await Promise.all([
        latestRunsByProject(workspace.id),
        openIssuesByProject(workspace.id),
      ]);
      return c.json({
        workspace: { id: workspace.slug, slug: workspace.slug, name: workspace.name },
        projects: z
          .array(ProjectSummary)
          .parse(
            projects.map((p) =>
              toProjectSummary(p, latest.get(p.id) ?? null, openIssues.get(p.id) ?? 0),
            ),
          ),
      });
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/channels", {
      tags: ["workspace"],
      summary: "List the workspace's alert channels",
      guard,
      response: z.array(Channel),
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const rows = await getDb()
        .select()
        .from(schema.channels)
        .where(eq(schema.channels.workspaceId, workspace.id))
        .orderBy(schema.channels.createdAt);
      return c.json(
        z
          .array(Channel)
          .parse(rows.map((r) => ({ id: r.slug, name: r.name, kind: r.kind, target: r.target }))),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/teams", {
      tags: ["workspace"],
      summary: "List the workspace's teams",
      guard,
      response: z.array(Team),
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const rows = await getDb()
        .select()
        .from(schema.teams)
        .where(eq(schema.teams.workspaceId, workspace.id))
        .orderBy(schema.teams.createdAt);
      return c.json(
        z
          .array(Team)
          .parse(rows.map((t) => ({ id: t.slug, name: t.name, meta: t.meta, group: t.groupName }))),
      );
    },
  )

  /**
   * Connection list. `usedBy` is a `GROUP BY` over environments and the last test comes from a
   * `DISTINCT ON (connection_id)` join, so the row carries the outcome the drawer used to own.
   * `?fields=pick` returns only what a `Picker` renders.
   */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/connections", {
      tags: ["workspace"],
      summary: "List the workspace's connections",
      guard,
      // Not wired as `query`/`response`: `fields=pick` (read via raw `c.req.query()`, not a query
      // contract) branches into a different response shape (`ConnectionPick[]`) than the default
      // list, which itself is returned without a `.parse()` call.
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const db = getDb();
      // The sample's per-run database is part of the sample project, not a connection to manage.
      const rows = await db
        .select()
        .from(schema.connections)
        .where(
          and(
            eq(schema.connections.workspaceId, workspace.id),
            ne(schema.connections.secretArn, SAMPLE_SECRET),
          ),
        )
        .orderBy(schema.connections.type, schema.connections.name);
      if (c.req.query("fields") === "pick") {
        const q = (c.req.query("q") ?? "").trim().toLowerCase();
        const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
        return c.json(
          z.array(ConnectionPick).parse(
            rows
              .filter(
                (r) =>
                  !q || r.name.toLowerCase().includes(q) || r.account.toLowerCase().includes(q),
              )
              .slice(0, limit)
              .map((r) => ({ id: r.slug, name: r.name, type: r.type, account: r.account })),
          ),
        );
      }
      const [usage, tests] = await Promise.all([
        db.execute<{ connection_id: string; projects: number; environments: number }>(sql`
        select connection_id,
               count(distinct project_id)::int as projects,
               count(*)::int as environments
        from environments where workspace_id = ${workspace.id}
        group by connection_id`),
        db.execute<{
          connection_id: string;
          status: string;
          message: string;
          created_at: Date;
        }>(sql`
        select distinct on (connection_id) connection_id, status, message, created_at
        from connection_tests where workspace_id = ${workspace.id}
        order by connection_id, created_at desc`),
      ]);
      const byConn = new Map(usage.rows.map((r) => [r.connection_id, r]));
      const testByConn = new Map(tests.rows.map((r) => [r.connection_id, r]));
      const usedBy = (id: string) => {
        const u = byConn.get(id);
        if (!u) return "not used yet";
        return `${u.projects} project${u.projects === 1 ? "" : "s"} · ${u.environments} environment${u.environments === 1 ? "" : "s"}`;
      };
      const lastTest = (id: string) => {
        const t = testByConn.get(id);
        if (!t) return null;
        const status = ConnectionTestStatus.safeParse(t.status);
        if (!status.success) return null;
        return { status: status.data, message: t.message, at: ago(new Date(t.created_at)) };
      };
      return c.json(rows.map((r) => toConnectionSummary(r, usedBy(r.id), lastTest(r.id))));
    },
  )

  /**
   * Server-paged, server-filtered Connections table. `type`, `owner` and `expiring`
   * (the same filters the page had client-side) run in SQL; `q` matches name, account, type and
   * role. `types` and `ownerTeams` are facets over the whole workspace, ignoring the current
   * filters — like `RunsPage.jobs` in runs.ts — so the chips and the owner picker don't collapse
   * as the table narrows. Secrets are never selected here, same as the unpaged list above.
   */
  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/connections-page", {
      tags: ["workspace"],
      summary: "Get a server-paged, server-filtered page of connections",
      guard,
      // Not wired as `query`: the raw query strings are transformed (page/pageSize to numbers)
      // before `ConnectionsQuery.parse(...)`, so validating the raw query against the contract
      // directly would reject valid requests.
      response: ConnectionsPage,
    }),
    async (c) => {
      const { workspace } = c.get("tenant");
      const db = getDb();
      const raw = c.req.query();
      const q = ConnectionsQuery.parse({
        ...raw,
        page: raw.page ? Number(raw.page) : undefined,
        pageSize: raw.pageSize ? Number(raw.pageSize) : undefined,
      });
      // The sample's per-run database is part of the sample project, not a connection to manage.
      const scope = and(
        eq(schema.connections.workspaceId, workspace.id),
        ne(schema.connections.secretArn, SAMPLE_SECRET),
      );
      const expiringSoon = sql`${schema.connections.keyExpiresAt} is not null
        and ${schema.connections.keyExpiresAt} <= now() + interval '30 days'`;
      const needle = q.q.trim();
      const conditions = [scope];
      if (q.type !== "all")
        conditions.push(eq(schema.connections.type, q.type as ConnectionRow["type"]));
      if (q.owner !== "all") conditions.push(eq(schema.connections.ownerTeam, q.owner));
      if (q.expiring) conditions.push(expiringSoon);
      if (needle)
        conditions.push(
          sql`(${schema.connections.name} ilike ${`%${needle}%`}
            or ${schema.connections.account} ilike ${`%${needle}%`}
            or ${schema.connections.type}::text ilike ${`%${needle}%`}
            or ${schema.connections.role} ilike ${`%${needle}%`})`,
        );
      const filtered = and(...conditions);

      const [rows, [totalRow], typeRows, ownerRows, [expiringRow]] = await Promise.all([
        db
          .select()
          .from(schema.connections)
          .where(filtered)
          .orderBy(schema.connections.type, schema.connections.name)
          .limit(q.pageSize)
          .offset((q.page - 1) * q.pageSize),
        db.select({ total: sql<number>`count(*)::int` }).from(schema.connections).where(filtered),
        db
          .selectDistinctOn([schema.connections.type], { type: schema.connections.type })
          .from(schema.connections)
          .where(scope)
          .then((r) => r.map((x) => x.type)),
        db
          .select({ owner: schema.connections.ownerTeam, n: sql<number>`count(*)::int` })
          .from(schema.connections)
          .where(scope)
          .groupBy(schema.connections.ownerTeam)
          .orderBy(schema.connections.ownerTeam),
        db
          .select({ n: sql<number>`count(*)::int` })
          .from(schema.connections)
          .where(and(scope, expiringSoon)),
      ]);

      const ids = rows.map((r) => r.id);
      const [usage, tests] = await Promise.all([
        ids.length
          ? db
              .select({
                connectionId: schema.environments.connectionId,
                projects: sql<number>`count(distinct ${schema.environments.projectId})::int`,
                environments: sql<number>`count(*)::int`,
              })
              .from(schema.environments)
              .where(
                and(
                  eq(schema.environments.workspaceId, workspace.id),
                  inArray(schema.environments.connectionId, ids),
                ),
              )
              .groupBy(schema.environments.connectionId)
          : [],
        ids.length
          ? db
              .selectDistinctOn([schema.connectionTests.connectionId], {
                connectionId: schema.connectionTests.connectionId,
                status: schema.connectionTests.status,
                message: schema.connectionTests.message,
                createdAt: schema.connectionTests.createdAt,
              })
              .from(schema.connectionTests)
              .where(
                and(
                  eq(schema.connectionTests.workspaceId, workspace.id),
                  inArray(schema.connectionTests.connectionId, ids),
                ),
              )
              .orderBy(schema.connectionTests.connectionId, desc(schema.connectionTests.createdAt))
          : [],
      ]);
      const byConn = new Map(usage.map((r) => [r.connectionId, r]));
      const testByConn = new Map(tests.map((r) => [r.connectionId, r]));
      const usedBy = (id: string) => {
        const u = byConn.get(id);
        if (!u) return "not used yet";
        return `${u.projects} project${u.projects === 1 ? "" : "s"} · ${u.environments} environment${u.environments === 1 ? "" : "s"}`;
      };
      const lastTest = (id: string) => {
        const t = testByConn.get(id);
        if (!t) return null;
        const status = ConnectionTestStatus.safeParse(t.status);
        if (!status.success) return null;
        return { status: status.data, message: t.message, at: ago(t.createdAt) };
      };

      return c.json(
        ConnectionsPage.parse({
          items: rows.map((r) => toConnectionSummary(r, usedBy(r.id), lastTest(r.id))),
          total: totalRow?.total ?? 0,
          page: q.page,
          pageSize: q.pageSize,
          expiringCount: expiringRow?.n ?? 0,
          types: typeRows,
          ownerTeams: ownerRows.map((r) => ({ id: r.owner, count: r.n })),
        }),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/members", {
      tags: ["workspace"],
      summary: "List the workspace's members",
      guard,
      response: z.array(WorkspaceMember),
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const db = getDb();
      const rows = await db
        .select({ m: schema.memberships, u: schema.users })
        .from(schema.memberships)
        .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
        .where(eq(schema.memberships.workspaceId, workspace.id));
      const grants = await db
        .select({ g: schema.projectGrants, p: schema.projects })
        .from(schema.projectGrants)
        .innerJoin(schema.projects, eq(schema.projects.id, schema.projectGrants.projectId))
        .where(eq(schema.projectGrants.workspaceId, workspace.id));
      return c.json(
        z.array(WorkspaceMember).parse(
          rows.map(({ m, u }) =>
            toWorkspaceMember(
              m,
              u,
              grants
                .filter((g) => g.g.userId === u.id)
                .map((g) => ({ project: g.p.slug, role: g.g.role })),
              u.id === user.id,
            ),
          ),
        ),
      );
    },
  )

  .openapi(
    defineRoute("get", "/api/workspaces/:workspace/notifications", {
      tags: ["workspace"],
      summary: "List the current user's recent notifications",
      guard,
      response: z.array(Notification),
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const rows = await getDb()
        .select()
        .from(schema.notifications)
        .where(
          and(
            eq(schema.notifications.workspaceId, workspace.id),
            eq(schema.notifications.userId, user.id),
          ),
        )
        .orderBy(desc(schema.notifications.createdAt))
        .limit(50);
      return c.json(
        z.array(Notification).parse(
          rows.map((n) => {
            // `to` is stored as "<projectSlug>:<route>" (see alerts/evaluate.ts).
            const sep = n.to.indexOf(":");
            const projectSlug = sep >= 0 ? n.to.slice(0, sep) : "";
            const to = sep >= 0 ? n.to.slice(sep + 1) : n.to;
            return {
              id: n.id,
              severity: n.severity,
              text: n.text,
              rule: n.rule,
              channel: n.channel,
              when: ago(n.createdAt),
              to,
              projectSlug,
              read: n.readAt !== null,
            };
          }),
        ),
      );
    },
  )

  .openapi(
    defineRoute("post", "/api/workspaces/:workspace/notifications/read", {
      tags: ["workspace"],
      summary: "Mark notifications read",
      guard,
      body: NotificationsReadInput,
    }),
    async (c) => {
      const { workspace, user } = c.get("tenant");
      const body = NotificationsReadInput.parse(await c.req.json());
      const where = and(
        eq(schema.notifications.workspaceId, workspace.id),
        eq(schema.notifications.userId, user.id),
      );
      await getDb()
        .update(schema.notifications)
        .set({ readAt: new Date() })
        .where(body.ids === "all" ? where : and(where, inArray(schema.notifications.id, body.ids)));
      return c.json({ ok: true });
    },
  );
