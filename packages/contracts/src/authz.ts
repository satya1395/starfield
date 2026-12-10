import type { ProjectRole, WorkspaceRole } from "./index";

/**
 * One place for the permission matrix. This file is documentation: nothing calls `can()` at request
 * time, and the guards in `apps/api/src/lib/context.ts` are what enforce access — a rule changed
 * here is not a rule until the matching route guard changes too.
 * Workspace Owners/Admins inherit Admin on every project, and so does a `service` membership.
 * Members get only what they are granted.
 */
export type Actor = {
  userId: string;
  workspaceRole: WorkspaceRole;
  /** projectId → role, from direct grants and group mappings, already resolved */
  projectRoles: Record<string, ProjectRole>;
};

export type Action =
  | "workspace:manage"
  | "workspace:billing"
  | "connections:manage"
  | "connections:rotate"
  | "channels:manage"
  | "members:manage"
  /** Promoting someone to owner, demoting an owner, inviting as owner: owners only. */
  | "members:set_owner"
  | "projects:create"
  | "project:manage"
  | "project:read"
  | "jobs:write"
  | "runs:trigger"
  | "runs:override"
  | "runs:approve";

const projectRank: Record<ProjectRole, number> = { viewer: 1, developer: 2, admin: 3 };

function effectiveProjectRole(actor: Actor, projectId: string): ProjectRole | null {
  // `service` is here because `requireProject` grants it project admin; API-token callers rely on it.
  if (
    actor.workspaceRole === "owner" ||
    actor.workspaceRole === "admin" ||
    actor.workspaceRole === "service"
  )
    return "admin";
  return actor.projectRoles[projectId] ?? null;
}

export function can(actor: Actor, action: Action, projectId?: string): boolean {
  const ws = actor.workspaceRole;
  switch (action) {
    case "workspace:billing":
    case "members:set_owner":
      return ws === "owner";
    case "workspace:manage":
    case "connections:manage":
    case "connections:rotate":
    case "channels:manage":
    case "members:manage":
    case "projects:create":
      return ws === "owner" || ws === "admin";
    default: {
      if (!projectId) return false;
      const role = effectiveProjectRole(actor, projectId);
      if (!role) return false;
      const needed: Record<
        Exclude<
          Action,
          | "workspace:manage"
          | "workspace:billing"
          | "connections:manage"
          | "connections:rotate"
          | "channels:manage"
          | "members:manage"
          | "members:set_owner"
          | "projects:create"
        >,
        ProjectRole
      > = {
        "project:read": "viewer",
        "jobs:write": "developer",
        "runs:trigger": "developer",
        "runs:override": "developer",
        "runs:approve": "admin",
        "project:manage": "admin",
      };
      return projectRank[role] >= projectRank[needed[action]];
    }
  }
}
