import type { ProjectRole } from "@starfield/contracts";
import { useSuspenseQuery } from "@tanstack/react-query";
import { projectQuery } from "./api/queries";

/**
 * The caller's effective role on this project, straight off `ProjectDetail`.
 *
 * The workspace role cannot answer this: a project viewer and a project developer are both
 * workspace `member`, so only the project grant the API resolved tells them apart. The project
 * detail is already in the cache — the project route's loader ensures it — so this suspends only
 * in a test that renders a page on its own.
 */
export function useProjectRole(workspace: string, project: string): ProjectRole {
  const { data } = useSuspenseQuery(projectQuery(workspace, project));
  return data.role;
}

/**
 * May the caller change jobs and runs here? `developer` and `admin` may; a `viewer` may only read,
 * and the controls are hidden rather than disabled. This mirrors `requireProjectRole("developer")`
 * on the API, which is what actually refuses the request.
 */
export function useCanEdit(workspace: string, project: string): boolean {
  return useProjectRole(workspace, project) !== "viewer";
}

/**
 * May the caller change project settings, members, tokens, environments and the repository
 * connection? Only `admin` may. This mirrors `requireProjectRole("admin")` on the API (and the
 * `adminOnly` action list in `projectSettings.ts`'s `/settings/actions` handler), which is what
 * actually refuses the request.
 */
export function useCanAdmin(workspace: string, project: string): boolean {
  return useProjectRole(workspace, project) === "admin";
}
