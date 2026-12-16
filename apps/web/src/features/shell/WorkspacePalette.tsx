import type { ProjectSummary } from "@starfield/contracts";
import { type CommandItem, CommandPalette } from "@starfield/ui";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { workspaceNav } from "./workspaceNav";

export function WorkspacePalette({
  open,
  onOpenChange,
  workspace,
  projects,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: string;
  projects: ProjectSummary[];
}) {
  const navigate = useNavigate();
  const items = useMemo<CommandItem[]>(
    () => [
      ...workspaceNav.map((n) => ({
        id: `ws:${n.id}`,
        label: n.label,
        group: "Workspace",
        onSelect: () =>
          navigate({ to: "/w/$workspace/$section", params: { workspace, section: n.id } }),
      })),
      ...projects.map((p) => ({
        id: `project:${p.slug}`,
        label: p.name,
        meta: `${p.ownerTeam} · ${p.health}`,
        group: "Projects",
        keywords: ["open", "switch"],
        onSelect: () =>
          navigate({ to: "/w/$workspace/p/$project", params: { workspace, project: p.slug } }),
      })),
    ],
    [navigate, workspace, projects],
  );
  return (
    <CommandPalette
      open={open}
      onOpenChange={onOpenChange}
      items={items}
      placeholder="Jump to a workspace screen or project…"
    />
  );
}
