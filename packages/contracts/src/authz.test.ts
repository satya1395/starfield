import { describe, expect, it } from "vitest";
import { type Actor, can } from "./authz";

const member = (roles: Actor["projectRoles"]): Actor => ({
  userId: "u1",
  workspaceRole: "member",
  projectRoles: roles,
});

describe("can", () => {
  it("workspace admins inherit project admin", () => {
    const admin: Actor = { userId: "a", workspaceRole: "admin", projectRoles: {} };
    expect(can(admin, "runs:approve", "p1")).toBe(true);
    expect(can(admin, "workspace:billing")).toBe(false);
  });
  it("only owners may set the owner role", () => {
    const owner: Actor = { userId: "o", workspaceRole: "owner", projectRoles: {} };
    const admin: Actor = { userId: "a", workspaceRole: "admin", projectRoles: {} };
    expect(can(owner, "members:set_owner")).toBe(true);
    expect(can(admin, "members:set_owner")).toBe(false);
    expect(can(admin, "members:manage")).toBe(true);
  });
  it("service memberships act as project admin, as requireProject treats them", () => {
    const svc: Actor = { userId: "s", workspaceRole: "service", projectRoles: {} };
    expect(can(svc, "jobs:write", "p1")).toBe(true);
    expect(can(svc, "runs:approve", "p1")).toBe(true);
    expect(can(svc, "members:set_owner")).toBe(false);
  });
  it("members only get granted projects", () => {
    const m = member({ p1: "developer" });
    expect(can(m, "runs:trigger", "p1")).toBe(true);
    expect(can(m, "runs:approve", "p1")).toBe(false);
    expect(can(m, "project:read", "p2")).toBe(false);
    expect(can(m, "connections:manage")).toBe(false);
  });
});
