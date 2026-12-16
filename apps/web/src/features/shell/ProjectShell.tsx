import {
  AppShell,
  Banner,
  Breadcrumbs,
  type Crumb,
  SidebarBrand,
  SidebarFooter,
  SidebarItem,
  SidebarNav,
  SidebarRoot,
  SidebarSection,
  TopBar,
  TopBarDocs,
  TopBarSearch,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import {
  meQuery,
  projectBadgesQuery,
  projectQuery,
  useLogout,
  workspaceQuery,
} from "@/lib/api/queries";
import { DEFAULT_ENV } from "@/lib/search";
import { EnvironmentScope } from "./EnvironmentScope";
import { NotificationsMenu } from "./NotificationsMenu";
import { projectNav } from "./nav";
import { Palette } from "./Palette";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { ThemeToggle } from "./ThemeToggle";
import { TrialMeter } from "./TrialMeter";
import { UserMenu } from "./UserMenu";
import { useProjectNav } from "./useProjectNav";

const roleLabel: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
  service: "Service",
};

export function ProjectShell({
  workspace,
  project,
  env,
  children,
}: {
  workspace: string;
  project: string;
  env: string;
  children: ReactNode;
}) {
  const { data: me } = useSuspenseQuery(meQuery());
  const { data: overview } = useSuspenseQuery(workspaceQuery(workspace));
  const { data: detail } = useSuspenseQuery(projectQuery(workspace, project));
  // Tiny, un-polled read model for the four sidebar badges — not the Home page's data.
  const { data: badges } = useQuery(projectBadgesQuery(workspace, project));
  const go = useProjectNav(workspace, project);
  const navigate = useNavigate();
  const logout = useLogout();
  const [paletteOpen, setPaletteOpen] = useState(false);

  const pathname = useLocation({ select: (l) => l.pathname });
  const base = `/w/${workspace}/p/${project}`;
  const section = pathname.slice(base.length).replace(/^\//, "").split("/")[0] ?? "";
  const active = projectNav.find((n) => n.id === section) ?? projectNav[0];
  // A detail route adds its own crumb after the section: Models / orders, Runs / #4812.
  const tail = pathname.slice(base.length).replace(/^\//, "").split("/")[1] ?? "";

  const environment = detail.environments.find((e) => e.slug === env);
  const nonProd = environment && environment.kind !== "production";
  const membership = me.workspaces.find((w) => w.slug === workspace);

  const sidebarBadges: Record<string, { badge?: number; dot?: "err" | "warn" }> = {
    runs: badges?.runFailed ? { dot: "err" } : {},
    tests: badges && badges.testsFailed > 0 ? { badge: badges.testsFailed } : {},
    sources: badges?.staleSources ? { dot: "warn" } : {},
    issues: badges && badges.openIssues > 0 ? { badge: badges.openIssues } : {},
  };

  // Two crumbs (board): the project, then the section. The workspace lives in the project
  // switcher's menu and on the workspace screens.
  const crumbs: Crumb[] = [
    { label: project, mono: true, onClick: () => go("") },
    tail
      ? { label: active?.label ?? "Home", onClick: () => go(section) }
      : { label: active?.label ?? "Home" },
    ...(tail
      ? [{ label: section === "runs" ? `#${tail.replace(/^run_/, "")}` : tail, mono: true }]
      : []),
  ];

  const sidebar = (
    <SidebarRoot>
      <SidebarBrand />
      <ProjectSwitcher
        workspace={workspace}
        project={project}
        projects={overview.projects}
        meta={`Project · ${environment?.name ?? "Production"} · ${detail.project.repository.branch}`}
      />
      <SidebarNav>
        {projectNav.map((n, i) => {
          const prev = projectNav[i - 1];
          return (
            <div key={n.id || "home"} className="contents">
              {n.section && prev?.section !== n.section ? (
                <SidebarSection>Project</SidebarSection>
              ) : null}
              <SidebarItem
                icon={<n.icon />}
                active={active?.id === n.id}
                onClick={() => go(n.id)}
                {...sidebarBadges[n.id]}
              >
                {n.label}
              </SidebarItem>
            </div>
          );
        })}
      </SidebarNav>
      <div className="mt-auto flex flex-col">
        <TrialMeter workspace={workspace} />
        <SidebarFooter>
          <ThemeToggle />
        </SidebarFooter>
      </div>
    </SidebarRoot>
  );

  const topBar = (
    <TopBar>
      <Breadcrumbs items={crumbs} />
      {active?.environmentBound ? (
        <EnvironmentScope
          environments={detail.environments}
          env={env}
          onChange={(next) => go(active.id, { env: next })}
          onManage={() => go("environments")}
        />
      ) : null}
      <span className="flex-1" />
      <TopBarSearch onClick={() => setPaletteOpen(true)} />
      <NotificationsMenu
        workspace={workspace}
        onOpen={(to, projectSlug) =>
          !projectSlug || projectSlug === project
            ? go(to)
            : navigate({
                to: "/w/$workspace/p/$project/$",
                params: { workspace, project: projectSlug, _splat: to },
              })
        }
        onOpenRules={() => go("alerts")}
      />
      <TopBarDocs onClick={() => window.open("https://docs.getdbt.com", "_blank", "noopener")} />
      <UserMenu
        name={me.user.name}
        email={me.user.email}
        initials={me.user.initials}
        role={roleLabel[membership?.role ?? "member"] ?? "Member"}
        onProfile={() =>
          navigate({ to: "/w/$workspace/$section", params: { workspace, section: "profile" } })
        }
        onSignOut={() => logout.mutate()}
      />
    </TopBar>
  );

  return (
    <AppShell
      sidebar={sidebar}
      topBar={topBar}
      banner={
        nonProd && active?.environmentBound ? (
          <Banner
            action={
              <button
                type="button"
                className="font-medium underline-offset-2 hover:underline"
                onClick={() => go(active.id, { env: DEFAULT_ENV })}
              >
                Back to Production
              </button>
            }
          >
            Viewing <strong>{environment.name}</strong> · {environment.connection} ·{" "}
            <span className="font-mono">{environment.schema}</span> · runs, tests and sources below
            belong to this environment
          </Banner>
        ) : undefined
      }
    >
      {children}
      <Palette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        workspace={workspace}
        project={project}
        env={env}
        environments={detail.environments}
        projects={overview.projects}
        go={(path, opts) => {
          setPaletteOpen(false);
          go(path, opts);
        }}
      />
    </AppShell>
  );
}
