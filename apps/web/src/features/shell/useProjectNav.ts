import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { keepEnv } from "@/lib/search";

export interface ProjectNavOptions {
  env?: string;
  project?: string;
  /** Search fields of the screen being opened, e.g. `{ tab: "coverage" }`. */
  search?: Record<string, string | number | boolean>;
}
export type ProjectNav = (path: string, opts?: ProjectNavOptions) => void;

/**
 * Navigation inside a project that keeps the environment scope. `go("runs/run_4812")`
 * opens a nested path; `go("")` is Home. `go("", { env })` changes the scope. Search fields go in
 * `search`, never in the path: a `?` there is escaped and the screen never sees it.
 *
 * Another project has its own environments, so the scope is dropped when `project` changes.
 */
export function useProjectNav(workspace: string, project: string): ProjectNav {
  const navigate = useNavigate();
  return useCallback<ProjectNav>(
    (path, opts) => {
      const target = opts?.project ?? project;
      const params = { workspace, project: target };
      const search = (prev: { env?: string }) => ({
        ...opts?.search,
        ...(opts?.env !== undefined
          ? keepEnv({ env: opts.env })
          : target === project
            ? keepEnv(prev)
            : {}),
      });
      if (path === "") {
        navigate({ to: "/w/$workspace/p/$project", params, search });
        return;
      }
      navigate({
        to: "/w/$workspace/p/$project/$",
        params: { ...params, _splat: path },
        search,
      });
    },
    [navigate, workspace, project],
  );
}
