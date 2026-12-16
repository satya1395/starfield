import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Database,
  GitBranch,
  Home,
  Play,
  Settings,
  Share2,
  Sliders,
} from "lucide-react";
import { useState } from "react";
import { AppShell, Banner, PageHeader } from "./app-shell";
import { Button } from "./button";
import { Badge } from "./chip";
import { Card, StatTile } from "./misc";
import {
  SidebarFooter,
  SidebarItem,
  SidebarNav,
  SidebarProjectSwitcher,
  SidebarRoot,
  SidebarSection,
  SidebarUser,
  SidebarWorkspace,
} from "./sidebar";
import { StatusText } from "./status-badge";
import {
  Table,
  TableBody,
  TableCell,
  TableCellStack,
  TableHead,
  TableHeader,
  TableRow,
} from "./table";
import {
  Breadcrumbs,
  EnvironmentPill,
  TopBar,
  TopBarBell,
  TopBarDocs,
  TopBarSearch,
} from "./top-bar";

const meta = { title: "Composition/Shell", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj;

function ShellDemo({ env = "prod" }: { env?: "prod" | "staging" }) {
  const [active, setActive] = useState("home");
  const nav = [
    ["home", "Home", <Home key="h" />],
    ["runs", "Runs", <Play key="r" />],
    ["jobs", "Jobs", <Calendar key="j" />],
    ["tests", "Tests", <CheckCircle2 key="t" />],
    ["lineage", "Lineage", <Share2 key="l" />],
    ["sources", "Sources", <Database key="s" />],
    ["issues", "Issues", <AlertTriangle key="i" />],
  ] as const;
  const badges: Record<string, { badge?: number; dot?: "err" | "warn" }> = {
    runs: { dot: "err" },
    tests: { badge: 2 },
    sources: { dot: "warn" },
    issues: { badge: 9 },
  };
  return (
    <AppShell
      sidebar={
        <SidebarRoot>
          <SidebarWorkspace name="Acme Data" />
          <SidebarProjectSwitcher project="acme-analytics" meta="Project · Production · main" />
          <SidebarNav>
            {nav.map(([id, label, icon]) => (
              <SidebarItem
                key={id}
                icon={icon}
                active={active === id}
                onClick={() => setActive(id)}
                {...badges[id]}
              >
                {label}
              </SidebarItem>
            ))}
            <SidebarSection>Project</SidebarSection>
            <SidebarItem
              icon={<GitBranch />}
              active={active === "repository"}
              onClick={() => setActive("repository")}
            >
              Repository
            </SidebarItem>
            <SidebarItem
              icon={<Sliders />}
              active={active === "environments"}
              onClick={() => setActive("environments")}
            >
              Environments
            </SidebarItem>
            <SidebarItem
              icon={<Settings />}
              active={active === "settings"}
              onClick={() => setActive("settings")}
            >
              Settings
            </SidebarItem>
          </SidebarNav>
          <SidebarFooter>
            <SidebarUser name="Uma Torres" role="Admin" initials="UT" />
          </SidebarFooter>
        </SidebarRoot>
      }
      topBar={
        <TopBar>
          <Breadcrumbs
            items={[
              { label: "Acme Data", onClick: () => {} },
              { label: "acme-analytics", onClick: () => {} },
              { label: "Home" },
            ]}
          />
          <EnvironmentPill
            name={env === "prod" ? "Production" : "Staging"}
            production={env === "prod"}
          />
          <span className="flex-1" />
          <TopBarSearch onClick={() => {}} />
          <TopBarBell unread />
          <TopBarDocs />
        </TopBar>
      }
      banner={
        env === "staging" ? (
          <Banner
            action={
              <button type="button" className="font-medium">
                Back to Production
              </button>
            }
          >
            Staging environment · snowflake-dev · ANALYTICS_STAGING
          </Banner>
        ) : undefined
      }
    >
      <PageHeader
        title="acme-analytics"
        meta={<span className="text-fg-subtle">Production · synced 2 min ago</span>}
        actions={
          <>
            <Button>
              <Share2 className="size-4" aria-hidden /> View lineage
            </Button>
            <Button variant="primary">
              <Play className="size-3.5" aria-hidden /> Run now
            </Button>
          </>
        }
      />
      <div className="grid grid-cols-4 gap-4">
        <StatTile
          label="Last run"
          value="Failed"
          sub="daily_build · 142 models · 6m 41s"
          tone="err"
          onClick={() => {}}
        />
        <StatTile
          label="Data tests"
          value="316"
          suffix="/322"
          sub="2 failed · 4 warnings"
          onClick={() => {}}
        />
        <StatTile
          label="Source freshness"
          value="11"
          suffix="/12"
          sub="stripe.payments stale"
          onClick={() => {}}
        />
        <StatTile
          label="Run duration"
          value="5m 52s"
          delta={{ text: "+8%", tone: "warn" }}
          sub="vs prior 14d"
          onClick={() => {}}
        />
      </div>
      <Card
        title="Recent runs"
        meta="last 6"
        actions={
          <Button variant="link" size="sm">
            Run history
          </Button>
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Run</TableHead>
              <TableHead>Job</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Duration</TableHead>
              <TableHead>Started</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow clickable>
              <TableCell mono muted>
                #4813
              </TableCell>
              <TableCell>
                <TableCellStack
                  primary={
                    <span className="flex items-center gap-1.5">
                      daily_build <Badge tone="accent">Overridden</Badge>
                    </span>
                  }
                  secondary="Manual · --select +orders"
                  mono
                />
              </TableCell>
              <TableCell>
                <StatusText status="running">Running</StatusText>
              </TableCell>
              <TableCell mono>2m 05s</TableCell>
              <TableCell muted>2 min ago</TableCell>
            </TableRow>
            <TableRow clickable>
              <TableCell mono muted>
                #4812
              </TableCell>
              <TableCell>
                <TableCellStack primary="daily_build" secondary="Scheduled" mono />
              </TableCell>
              <TableCell>
                <StatusText status="err">Failed</StatusText>
              </TableCell>
              <TableCell mono>6m 41s</TableCell>
              <TableCell muted>18 min ago</TableCell>
            </TableRow>
            <TableRow clickable>
              <TableCell mono muted>
                #4811
              </TableCell>
              <TableCell>
                <TableCellStack primary="hourly_freshness" secondary="Scheduled" mono />
              </TableCell>
              <TableCell>
                <StatusText status="warn">Warning</StatusText>
              </TableCell>
              <TableCell mono>0m 52s</TableCell>
              <TableCell muted>38 min ago</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </Card>
    </AppShell>
  );
}

export const Production: Story = { render: () => <ShellDemo /> };
export const StagingScope: Story = { render: () => <ShellDemo env="staging" /> };
