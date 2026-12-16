import {
  AppShell,
  Breadcrumbs,
  type Crumb,
  SidebarFooter,
  SidebarItem,
  SidebarNav,
  SidebarRoot,
  SidebarSection,
  SidebarWorkspace,
  TopBar,
  TopBarDocs,
  TopBarSearch,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { group, identify } from "@/lib/analytics";
import { getStartedQuery, meQuery, useLogout, workspaceQuery } from "@/lib/api/queries";
import { useUiStore } from "@/lib/stores/ui";
import { NotificationsMenu } from "./NotificationsMenu";
import { ThemeToggle } from "./ThemeToggle";
import { TrialMeter } from "./TrialMeter";
import { UserMenu } from "./UserMenu";
import { WorkspacePalette } from "./WorkspacePalette";
import { GET_STARTED, workspaceNav } from "./workspaceNav";

const roleLabel: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
  service: "Service",
};

/** Workspace-level chrome: governance screens shared by every project. */
export function WorkspaceShell({
  workspace,
  children,
}: {
  workspace: string;
  children: ReactNode;
}) {
  const { data: me } = useSuspenseQuery(meQuery());
  const { data: overview } = useSuspenseQuery(workspaceQuery(workspace));
  const navigate = useNavigate();
  const logout = useLogout();
  useEffect(() => {
    identify(me.user.id, { email: me.user.email, name: me.user.name });
  }, [me.user.id, me.user.email, me.user.name]);
  useEffect(() => {
    group("workspace", workspace);
  }, [workspace]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const lastProject = useUiStore((s) => s.lastProject[workspace]);
  const backTo = overview.projects.find((p) => p.slug === lastProject) ?? overview.projects[0];

  const pathname = useLocation({ select: (l) => l.pathname });
  const section = pathname.slice(`/w/${workspace}/`.length).split("/")[0] ?? "projects";
  // Get started stays in the sidebar until its three steps are done (or while it is open).
  const { data: started } = useQuery(getStartedQuery(workspace));
  const nav = workspaceNav.filter(
    (n) => n.id !== GET_STARTED || section === GET_STARTED || (started && started.done < 3),
  );
  const active =
    section === "profile"
      ? null
      : (workspaceNav.find((n) => n.id === section) ?? nav.find((n) => n.id === "projects"));
  const membership = me.workspaces.find((w) => w.slug === workspace);

  const goSection = (id: string) =>
    navigate({ to: "/w/$workspace/$section", params: { workspace, section: id } });

  const crumbs: Crumb[] = [
    { label: overview.workspace.name, onClick: () => goSection("projects") },
    { label: section === "profile" ? "Profile" : (active?.label ?? "Projects") },
  ];

  return (
    <AppShell
      sidebar={
        <SidebarRoot>
          <SidebarWorkspace name={overview.workspace.name} />
          <SidebarNav label="Workspace">
            {backTo ? (
              <SidebarItem
                icon={<ArrowLeft />}
                className="my-1.5 border border-sidebar-border bg-sidebar-inset font-mono text-sm"
                onClick={() =>
                  navigate({
                    to: "/w/$workspace/p/$project",
                    params: { workspace, project: backTo.slug },
                  })
                }
              >
                {backTo.name}
              </SidebarItem>
            ) : null}
            <SidebarSection>Workspace</SidebarSection>
            {nav.map((n) => (
              <SidebarItem
                key={n.id}
                icon={<n.icon />}
                active={active?.id === n.id}
                onClick={() => goSection(n.id)}
              >
                {n.id === GET_STARTED && started ? (
                  <span className="flex items-center justify-between gap-2">
                    {n.label}
                    <span className="rounded-pill bg-accent/30 px-1.5 font-mono text-xs leading-4 text-sidebar-fg-strong">
                      {started.done}/3
                    </span>
                  </span>
                ) : (
                  n.label
                )}
              </SidebarItem>
            ))}
          </SidebarNav>
          <div className="mt-auto flex flex-col">
            <TrialMeter workspace={workspace} />
            <SidebarFooter>
              <ThemeToggle />
            </SidebarFooter>
          </div>
        </SidebarRoot>
      }
      topBar={
        <TopBar>
          <Breadcrumbs items={crumbs} />
          <span className="flex-1" />
          <TopBarSearch
            onClick={() => setPaletteOpen(true)}
            placeholder="Search projects, members, connections…"
          />
          <NotificationsMenu
            workspace={workspace}
            onOpen={(to, projectSlug) => {
              const project = projectSlug || backTo?.slug;
              if (project)
                navigate({
                  to: "/w/$workspace/p/$project/$",
                  params: { workspace, project, _splat: to },
                });
            }}
            onOpenRules={() => goSection("channels")}
          />
          <TopBarDocs
            onClick={() => window.open("https://docs.getdbt.com", "_blank", "noopener")}
          />
          <UserMenu
            name={me.user.name}
            email={me.user.email}
            initials={me.user.initials}
            role={roleLabel[membership?.role ?? "member"] ?? "Member"}
            onProfile={() => goSection("profile")}
            onSignOut={() => logout.mutate()}
          />
        </TopBar>
      }
    >
      {children}
      <WorkspacePalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        workspace={workspace}
        projects={overview.projects}
      />
    </AppShell>
  );
}
