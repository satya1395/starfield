import { EmptyState, PageHeader } from "@starfield/ui";
import { createFileRoute } from "@tanstack/react-router";
import { projectNav } from "@/features/shell/nav";

/** Catch-all for a project-scoped path with no route of its own; every `projectNav` item now has
 * its own route file, so this only renders for an unknown or future section. */
export const Route = createFileRoute("/w/$workspace/p/$project/$")({
  component: ProjectSectionPlaceholder,
});

function ProjectSectionPlaceholder() {
  const { _splat } = Route.useParams();
  const [section, ...rest] = (_splat ?? "").split("/");
  const item = projectNav.find((n) => n.id === section);
  const title = item?.label ?? section ?? "Screen";
  return (
    <>
      <PageHeader
        title={title}
        meta={rest.length ? <span className="font-mono">{rest.join("/")}</span> : undefined}
      />
      <EmptyState title={`${title} is next`} description="This screen does not exist yet." />
    </>
  );
}
