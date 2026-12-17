import { and, eq, inArray } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { currentUser } from "../auth/session";
import { getDb, schema, withTenant } from "../db";
import { forbidden, notFound, unauthorized } from "./http";

export type User = typeof schema.users.$inferSelect;
export type Workspace = typeof schema.workspaces.$inferSelect;
export type Membership = typeof schema.memberships.$inferSelect;
export type Project = typeof schema.projects.$inferSelect;

export interface Tenant {
  user: User;
  workspace: Workspace;
  membership: Membership;
}

type Vars = {
  user: User;
  tenant: Tenant;
  project: Project;
  projectRole: "admin" | "developer" | "viewer";
};
export type AppContext = Context<{ Variables: Vars }>;

/** Requires a signed session cookie. */
export const requireUser: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
  const user = await currentUser(c);
  if (!user) throw unauthorized();
  c.set("user", user);
  await next();
};

/** Finds `:workspace` (slug) and the user's membership of it, and sets `tenant`. */
async function resolveTenant(c: AppContext): Promise<Workspace> {
  const user = c.get("user");
  const slug = c.req.param("workspace");
  if (!slug) throw notFound("Workspace not found");
  const db = getDb();
  const [row] = await db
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
    .limit(1);
  if (!row) throw forbidden("You are not a member of this workspace");
  if (row.membership.deprovisionedAt) throw forbidden("Your access was deprovisioned");
  c.set("tenant", { user, workspace: row.workspace, membership: row.membership });
  return row.workspace;
}

/** Resolves `:workspace` (slug) and checks membership. Every tenant query goes through this. */
export const requireWorkspace: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
  const workspace = await resolveTenant(c);
  // The rest of the request runs fenced to this workspace by row-level security (docs/SECURITY.md).
  await withTenant(workspace.id, () => next());
};

const roleRank = { viewer: 0, developer: 1, admin: 2 } as const;

/** The group-mapping target that means every project in the workspace, current and future. */
export const ALL_PROJECTS = "all projects";

/**
 * Resolves `:project` (slug) inside the tenant and computes the caller's project role.
 * Workspace owners/admins inherit admin; members need a direct grant or a group grant.
 */
export const requireProject: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
  const { workspace, membership, user } = c.get("tenant");
  const slug = c.req.param("project");
  if (!slug) throw notFound("Project not found");
  const db = getDb();
  const [project] = await db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, workspace.id), eq(schema.projects.slug, slug)))
    .limit(1);
  if (!project) throw notFound("Project not found");
  let role: "admin" | "developer" | "viewer" | null =
    membership.role === "owner" || membership.role === "admin" || membership.role === "service"
      ? "admin"
      : null;
  if (!role) {
    const grants = await db
      .select()
      .from(schema.projectGrants)
      .where(eq(schema.projectGrants.projectId, project.id));
    for (const g of grants) {
      const applies =
        g.userId === user.id || (g.groupName !== null && membership.groups.includes(g.groupName));
      if (applies && (!role || roleRank[g.role] > roleRank[role])) role = g.role;
    }
    // A group mapped to "all projects" has no grant rows (it covers projects created later
    // too), so its role comes from the mapping itself.
    if (membership.groups.length) {
      const mapped = await db
        .select({ mappings: schema.groups.mappings })
        .from(schema.groups)
        .where(
          and(
            eq(schema.groups.workspaceId, workspace.id),
            inArray(schema.groups.name, membership.groups),
          ),
        );
      for (const g of mapped)
        for (const m of g.mappings)
          if (m.project === ALL_PROJECTS && (!role || roleRank[m.role] > roleRank[role]))
            role = m.role;
    }
  }
  if (!role)
    throw forbidden("You do not have access to this project. Ask its owner team for access.");
  c.set("project", project);
  c.set("projectRole", role);
  await next();
};

/**
 * `requireWorkspace` and `requireProject` in one, for a handler that waits on something slow: the
 * same checks, in a transaction that ends before the handler starts, so that no connection is held
 * meanwhile. The handler must read and write inside `withTenant(workspace.id, …)` itself; outside
 * it, queries run as the owner, without RLS.
 */
export const requireProjectUnscoped: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
  const workspace = await resolveTenant(c);
  await withTenant(workspace.id, () => requireProject(c, async () => {}));
  await next();
};

/** Guards mutations: developers can run and edit jobs; only admins change settings and access. */
export const requireProjectRole =
  (min: "developer" | "admin"): MiddlewareHandler<{ Variables: Vars }> =>
  async (c, next) => {
    const role = c.get("projectRole");
    if (roleRank[role] < roleRank[min])
      throw forbidden(`This action needs the ${min} role on the project`);
    await next();
  };

/** Workspace-level admin actions (members, connections, channels, governance). */
export const requireWorkspaceAdmin: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
  const { membership } = c.get("tenant");
  if (membership.role !== "owner" && membership.role !== "admin")
    throw forbidden("This action needs a workspace admin");
  await next();
};

export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("")
    .slice(0, 2);
