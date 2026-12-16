import type { ProjectHealth, ProjectSummary } from "@starfield/contracts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  SidebarProjectSwitcher,
  type Status,
  StatusDot,
} from "@starfield/ui";
import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useProjectNav } from "./useProjectNav";

const healthStatus: Record<ProjectHealth, Status> = {
  healthy: "ok",
  failing: "err",
  warning: "warn",
  running: "running",
  paused: "neutral",
  archived: "neutral",
};

export function ProjectSwitcher({
  workspace,
  project,
  projects,
  meta,
}: {
  workspace: string;
  project: string;
  projects: ProjectSummary[];
  meta: string;
}) {
  const [open, setOpen] = useState(false);
  const go = useProjectNav(workspace, project);
  const navigate = useNavigate();

  // ⌘P / Ctrl+P opens the switcher; the browser print dialog is rarely wanted in-app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <SidebarProjectSwitcher project={project} meta={meta} open={open} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[300px]">
        <DropdownMenuLabel>
          <span className="flex items-center gap-2">
            <span className="flex-1">Projects · {projects.length}</span>
            <span className="font-normal normal-case text-fg-subtle">{workspace}</span>
          </span>
        </DropdownMenuLabel>
        {projects.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => go("", { project: p.slug, env: undefined })}>
            <span className="flex items-center gap-2">
              <StatusDot status={healthStatus[p.health]} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-mono text-sm font-medium">
                  {p.name}
                  {p.slug === project ? (
                    <span className="ml-1.5 text-xs font-normal text-fg-subtle">current</span>
                  ) : null}
                </span>
                <span className="truncate text-xs font-normal text-fg-subtle">
                  {p.lastRun ? `${p.lastRun.status} · ${p.lastRun.when}` : "No runs yet"}
                </span>
              </span>
              {p.openIssues ? (
                <span className="rounded-pill bg-err px-1.5 font-mono text-2xs leading-4 text-white">
                  {p.openIssues}
                </span>
              ) : null}
            </span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <div className="flex items-center gap-2 px-2 py-1.5 text-sm">
          <button
            type="button"
            className="text-accent-fg hover:underline"
            onClick={() => {
              setOpen(false);
              navigate({
                to: "/w/$workspace/$section",
                params: { workspace, section: "projects" },
              });
            }}
          >
            All projects
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="flex items-center gap-1 text-accent-fg hover:underline"
            onClick={() => {
              setOpen(false);
              navigate({ to: "/w/$workspace/projects/new", params: { workspace } });
            }}
          >
            <Plus className="size-3.5" aria-hidden /> New project
          </button>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
