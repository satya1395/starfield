import type { EnvironmentSummary, ProjectSummary } from "@starfield/contracts";
import { type CommandItem, CommandPalette } from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useOpenLineage } from "@/features/lineage/nav";
import { searchIndexQuery } from "@/lib/api/queries";
import { projectNav } from "./nav";
import type { ProjectNav } from "./useProjectNav";

export function Palette({
  open,
  onOpenChange,
  workspace,
  project,
  env,
  environments,
  projects,
  go,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: string;
  project: string;
  env: string;
  environments: EnvironmentSummary[];
  projects: ProjectSummary[];
  go: ProjectNav;
}) {
  const { data: index } = useQuery({ ...searchIndexQuery(workspace, project), enabled: open });
  const openLineage = useOpenLineage(workspace, project);

  const items = useMemo<CommandItem[]>(() => {
    const out: CommandItem[] = projectNav.map((n) => ({
      id: `screen:${n.id}`,
      label: n.label,
      group: "Screens",
      keywords: ["go", "open"],
      onSelect: () => go(n.id),
    }));
    for (const e of environments) {
      if (e.slug === env) continue;
      out.push({
        id: `env:${e.slug}`,
        label: `View ${e.name}`,
        meta: `${e.connection} · ${e.schema}`,
        group: "Environment",
        keywords: ["scope", "switch", "environment"],
        onSelect: () => go("", { env: e.slug }),
      });
    }
    for (const p of projects) {
      if (p.slug === project) continue;
      out.push({
        id: `project:${p.slug}`,
        label: p.name,
        meta: `${p.ownerTeam} · ${p.health}`,
        group: "Projects",
        keywords: ["switch", "project"],
        onSelect: () => go("", { project: p.slug }),
      });
    }
    if (index) {
      for (const j of index.jobs)
        out.push({
          id: `job:${j.id}`,
          label: j.name,
          meta: j.meta,
          group: "Jobs",
          onSelect: () => go(`jobs/${j.id}`),
        });
      for (const r of index.runs)
        out.push({
          id: `run:${r.id}`,
          label: r.label,
          meta: r.meta,
          group: "Runs",
          onSelect: () => go(`runs/${r.id}`),
        });
      for (const t of index.tests)
        out.push({
          id: `test:${t.id}`,
          label: t.name,
          meta: t.model,
          group: "Tests",
          onSelect: () => go("tests", { search: { q: t.name } }),
        });
      for (const s of index.sources)
        out.push({
          id: `source:${s.id}`,
          label: s.name,
          meta: s.loader,
          group: "Sources",
          onSelect: () => go("sources", { search: { q: s.name } }),
        });
      for (const m of index.models)
        out.push({
          id: `model:${m.id}`,
          label: m.name,
          meta: m.path,
          group: "Models",
          onSelect: () => openLineage(m.id),
        });
    }
    return out;
  }, [index, environments, projects, env, project, go, openLineage]);

  return <CommandPalette open={open} onOpenChange={onOpenChange} items={items} />;
}
