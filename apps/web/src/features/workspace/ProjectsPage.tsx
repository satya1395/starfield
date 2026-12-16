import type {
  AccessGrant,
  GovernanceInput,
  ProjectRole,
  WorkspaceProject,
} from "@starfield/contracts";
import {
  Button,
  Card,
  Checkbox,
  cn,
  Drawer,
  DrawerContent,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Picker,
  type PickerItem,
  SearchInput,
  SegmentedControl,
  Spinner,
  StatTile,
  StatusText,
  SwitchRow,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsList,
  TabsTrigger,
  Toolbar,
  toast,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Avatar } from "@/features/shared/Avatar";
import { TeamPicker } from "@/features/shared/pickers";
import {
  governanceQuery,
  membersGroupsQuery,
  membersPeopleQuery,
  useGovernance,
  useWorkspaceProjectsAction,
  workspaceProjectsQuery,
} from "@/lib/api/queries";

type Health = "active" | "failing" | "paused" | "archived" | "all";
const healthStatus = {
  healthy: "ok",
  failing: "err",
  warning: "warn",
  running: "running",
  paused: "neutral",
  archived: "neutral",
} as const;
const healthLabel = {
  healthy: "Healthy",
  failing: "Failing",
  warning: "Warnings",
  running: "Running",
  paused: "Paused",
  archived: "Archived",
} as const;

export function WorkspaceProjectsPage({
  workspace,
  governance,
  onGovernance,
}: {
  workspace: string;
  governance: string | null;
  onGovernance: (id: string | null) => void;
}) {
  const { data } = useSuspenseQuery(workspaceProjectsQuery(workspace));
  const act = useWorkspaceProjectsAction(workspace);
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [health, setHealth] = useState<Health>("active");
  const [owner, setOwner] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const needle = q.trim().toLowerCase();
  const rows = data.projects.filter(
    (p) =>
      (!needle ||
        p.name.includes(needle) ||
        p.repo.includes(needle) ||
        p.ownerTeamId.includes(needle)) &&
      (!owner || p.ownerTeamId === owner) &&
      (health === "all" ||
        (health === "active"
          ? !p.archived
          : health === "failing"
            ? p.health === "failing"
            : health === "paused"
              ? p.paused
              : p.archived)),
  );
  // Only offer the transition the selection can actually make.
  const toPause = data.projects.filter((p) => selected.has(p.id) && !p.paused).map((p) => p.id);
  const toResume = data.projects.filter((p) => selected.has(p.id) && p.paused).map((p) => p.id);
  const open = (p: WorkspaceProject) =>
    navigate({ to: "/w/$workspace/p/$project", params: { workspace, project: p.slug } });
  const edit = (p: WorkspaceProject) =>
    navigate({ to: "/w/$workspace/p/$project/settings", params: { workspace, project: p.slug } });
  const gov = governance && data.projects.some((p) => p.id === governance) ? governance : null;
  // Owner teams that actually own a project here; the 120-row workspace team list stays unloaded.
  const ownerItems = useMemo<PickerItem[]>(() => {
    const counts = new Map<string, number>();
    for (const p of data.projects) counts.set(p.ownerTeamId, (counts.get(p.ownerTeamId) ?? 0) + 1);
    return [
      { id: "__any", label: "Any owner team" },
      ...[...counts].map(([id, n]) => ({
        id,
        label: id,
        meta: `${n} project${n === 1 ? "" : "s"}`,
      })),
    ];
  }, [data.projects]);

  return (
    <>
      <PageHeader
        title="Projects"
        meta={<span className="text-fg-subtle">{data.projects.length} projects</span>}
        actions={
          <Button
            variant="primary"
            onClick={() => navigate({ to: "/w/$workspace/projects/new", params: { workspace } })}
          >
            <Plus className="size-3.5" aria-hidden /> New project
          </Button>
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Open issues"
          value={data.openIssues}
          sub="across all projects"
          tone={data.openIssues ? "err" : "default"}
          onClick={() => setHealth("failing")}
        />
      </div>
      <Card>
        <Toolbar>
          <SearchInput
            value={q}
            onValueChange={setQ}
            placeholder="Search projects or repos"
            aria-label="Search projects"
            className="w-[240px]"
          />
          <SegmentedControl
            aria-label="Health"
            value={health}
            onValueChange={(v) => setHealth(v as Health)}
            options={[
              { value: "active", label: "Active" },
              { value: "failing", label: "Failing" },
              { value: "paused", label: "Paused" },
              { value: "archived", label: "Archived" },
              { value: "all", label: "All" },
            ]}
          />
          <div className="w-[240px]">
            <Picker
              aria-label="Owner team"
              items={ownerItems}
              value={owner ?? "__any"}
              onValueChange={(id) => setOwner(id === "__any" ? null : id)}
              placeholder="Owner team…"
              mono={false}
            />
          </div>
          {selected.size ? (
            <span className="flex items-center gap-1.5 text-sm">
              <span className="text-fg-muted">{selected.size} selected</span>
              {toPause.length ? (
                <Button
                  size="sm"
                  onClick={() =>
                    act.mutate(
                      { action: "pause", ids: toPause },
                      {
                        onSuccess: () => {
                          toast(
                            `Paused ${toPause.length} scheduler${toPause.length === 1 ? "" : "s"}`,
                          );
                          setSelected(new Set());
                        },
                      },
                    )
                  }
                >
                  Pause schedulers
                </Button>
              ) : null}
              {toResume.length ? (
                <Button
                  size="sm"
                  onClick={() =>
                    act.mutate(
                      { action: "resume", ids: toResume },
                      {
                        onSuccess: () => {
                          toast.success(
                            `Resumed ${toResume.length} scheduler${toResume.length === 1 ? "" : "s"}`,
                          );
                          setSelected(new Set());
                        },
                      },
                    )
                  }
                >
                  Resume
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </span>
          ) : null}
          <span className="flex-1" />
          <span className="text-xs text-fg-subtle">
            Showing {rows.length} of {data.projects.length}
          </span>
        </Toolbar>
        {data.projects.length === 0 ? (
          <EmptyState
            title="No projects yet"
            description="A project connects a dbt repository to a warehouse and runs its jobs. Get started walks through it, and the sample project needs no setup."
            action={
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  onClick={() =>
                    navigate({
                      to: "/w/$workspace/$section",
                      params: { workspace, section: "get-started" },
                    })
                  }
                >
                  Get started
                </Button>
                <Button
                  onClick={() =>
                    navigate({ to: "/w/$workspace/projects/new", params: { workspace } })
                  }
                >
                  New project
                </Button>
              </div>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No project matches."
            description="Archived projects are hidden unless the filter says otherwise."
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[36px]">
                  <Checkbox
                    aria-label="Select all"
                    checked={selected.size > 0 && selected.size === rows.length}
                    onCheckedChange={(v) =>
                      setSelected(v ? new Set(rows.map((r) => r.id)) : new Set())
                    }
                  />
                </TableHead>
                <TableHead>Project</TableHead>
                <TableHead className="w-[110px]">Health</TableHead>
                <TableHead className="w-[140px]">Last run</TableHead>
                <TableHead className="w-[90px]">Open issues</TableHead>
                <TableHead className="w-[110px]">Sources fresh</TableHead>
                <TableHead>Environments → connections</TableHead>
                <TableHead className="w-[190px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((p) => (
                <TableRow
                  key={p.id}
                  clickable
                  selected={selected.has(p.id)}
                  onClick={() => open(p)}
                  className={cn(p.archived && "opacity-55")}
                >
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      aria-label={`Select ${p.name}`}
                      checked={selected.has(p.id)}
                      onCheckedChange={(v) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (v) n.add(p.id);
                          else n.delete(p.id);
                          return n;
                        })
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-col">
                      <span className="font-mono text-sm font-medium">{p.name}</span>
                      <span className="text-xs text-fg-subtle">
                        {p.repo} · owner {p.ownerTeamId} · {p.jobs} jobs · {p.models} models
                      </span>
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusText status={healthStatus[p.health]}>{healthLabel[p.health]}</StatusText>
                  </TableCell>
                  <TableCell>
                    {p.lastRun ? (
                      <span className="flex flex-col">
                        <span>{p.lastRun.when}</span>
                        <span className="text-xs text-fg-subtle">{p.lastRun.job}</span>
                      </span>
                    ) : (
                      <span className="text-fg-subtle">never</span>
                    )}
                  </TableCell>
                  <TableCell className={cn("font-mono text-sm", p.openIssues && "text-err-fg")}>
                    {p.openIssues}
                  </TableCell>
                  <TableCell mono muted>
                    {p.freshness.fresh}/{p.freshness.total}
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      {p.environments.length ? (
                        p.environments.map((e) => (
                          <span
                            key={e.name}
                            className="rounded-pill border border-border px-2 font-mono text-2xs"
                          >
                            {e.name} · {e.connectionId}
                          </span>
                        ))
                      ) : (
                        <span className="text-xs text-fg-subtle">no environments</span>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                    {/* Housekeeping starts from this list, not from inside one project. With
                        Governance alone the row read as though access were the only thing about a
                        project you could change. */}
                    <span className="flex justify-end gap-1.5">
                      <Button size="sm" onClick={() => edit(p)}>
                        Edit project
                      </Button>
                      <Button size="sm" onClick={() => onGovernance(p.id)}>
                        Governance
                      </Button>
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <Drawer open={gov !== null} onOpenChange={(o) => !o && onGovernance(null)}>
        {gov ? (
          <GovernanceDrawer
            key={gov}
            workspace={workspace}
            slug={gov}
            onClose={() => onGovernance(null)}
          />
        ) : null}
      </Drawer>
    </>
  );
}

function GovernanceDrawer({
  workspace,
  slug,
  onClose,
}: {
  workspace: string;
  slug: string;
  onClose: () => void;
}) {
  const save = useGovernance(workspace);
  const act = useWorkspaceProjectsAction(workspace);
  const navigate = useNavigate();
  // The drawer owns its own read: grants never travel with the list.
  const { data: project } = useQuery(governanceQuery(workspace, slug));
  const [tab, setTab] = useState("owner");
  const [d, setD] = useState<GovernanceInput | null>(null);
  // People and groups load when the Access tab is opened, not with the drawer.
  const onAccess = tab === "access";
  const { data: people } = useQuery(
    membersPeopleQuery(workspace, { q: "", role: "member", status: "active", limit: 50 }, onAccess),
  );
  const { data: groups } = useQuery(membersGroupsQuery(workspace, onAccess));
  const [pick, setPick] = useState<string | null>(null);
  const [role, setRole] = useState<ProjectRole>("developer");
  const [typed, setTyped] = useState("");
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (project && !d)
      setD({
        ownerTeamId: project.ownerTeamId,
        paused: project.paused,
        archived: project.archived,
        grants: [...project.grants],
      });
  }, [project, d]);
  const granted = new Set(d?.grants.map((g) => g.id) ?? []);
  const pickItems = useMemo<PickerItem[]>(
    () => [
      ...(groups ?? [])
        .filter((g) => !granted.has(g.id))
        .map((g) => ({
          id: g.id,
          label: g.name,
          meta: `${g.people} people · ${g.oktaId}`,
          group: "Groups",
        })),
      ...(people?.members ?? [])
        .filter((m) => !granted.has(m.id))
        .map((m) => ({
          id: m.id,
          label: m.name,
          meta: `${m.email} · workspace ${m.role}`,
          group: "People",
        })),
    ],
    [groups, people, granted],
  );
  const setRoleOf = (id: string, next: ProjectRole) =>
    setD((cur) =>
      cur
        ? { ...cur, grants: cur.grants.map((x) => (x.id === id ? { ...x, role: next } : x)) }
        : cur,
    );
  const grant = () => {
    if (!pick || !d) return;
    const g = groups?.find((x) => x.id === pick);
    const m = people?.members.find((x) => x.id === pick);
    const next: AccessGrant | null = g
      ? { kind: "group", id: g.id, name: g.name, sub: `${g.people} people · ${g.oktaId}`, role }
      : m
        ? { kind: "member", id: m.id, name: m.name, sub: `${m.email} · workspace ${m.role}`, role }
        : null;
    if (next) setD({ ...d, grants: [...d.grants, next] });
    setPick(null);
  };
  if (!project || !d)
    return (
      <DrawerContent title="Project governance" subtitle={slug} width={560}>
        <div className="flex min-h-40 items-center justify-center text-fg-subtle">
          <Spinner size={16} />
        </div>
      </DrawerContent>
    );
  return (
    <DrawerContent
      title="Project governance"
      subtitle={`${project.slug} · ${project.repo}`}
      width={560}
      actions={
        <Button
          size="sm"
          onClick={() =>
            navigate({
              to: "/w/$workspace/p/$project/settings",
              params: { workspace, project: project.slug },
            })
          }
        >
          Open project settings
        </Button>
      }
      toolbar={
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="px-5">
            <TabsTrigger value="owner">Owner & status</TabsTrigger>
            <TabsTrigger value="access" count={d.grants.length}>
              Access
            </TabsTrigger>
            <TabsTrigger value="danger">Danger zone</TabsTrigger>
          </TabsList>
        </Tabs>
      }
      footer={
        <>
          <span className="flex-1 text-sm text-fg-subtle">
            Owner {d.ownerTeamId}
            {d.paused ? " · scheduler paused" : ""}
            {d.archived ? " · archived" : ""}
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() =>
              save.mutate(
                { id: project.slug, input: d },
                {
                  onSuccess: () => {
                    toast.success(`Saved governance for ${project.slug}`);
                    onClose();
                  },
                },
              )
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 px-5 py-4">
        {tab === "owner" ? (
          <>
            <Field
              label="Owner team"
              hint="Owners approve access requests and receive escalations for this project."
            >
              {() => (
                <TeamPicker
                  workspace={workspace}
                  value={d.ownerTeamId}
                  onChange={(ownerTeamId) => setD({ ...d, ownerTeamId })}
                />
              )}
            </Field>
            <div className="rounded-md border border-border">
              <SwitchRow
                label="Pause scheduler"
                description="Scheduled jobs stop; manual and CI runs still work"
                checked={d.paused}
                onCheckedChange={(paused) => setD({ ...d, paused })}
              />
              <SwitchRow
                label="Archive project"
                description="Read-only and hidden from switchers; history kept"
                checked={d.archived}
                onCheckedChange={(archived) => setD({ ...d, archived })}
              />
            </div>
            <p className="rounded-md border border-border bg-surface-subtle px-3 py-2 text-xs text-fg-muted">
              Repository, environments, jobs, alert rules and notifications are managed{" "}
              <strong>inside the project</strong> by its admins and developers. The workspace only
              decides who owns it, who can reach it, and whether it runs.
            </p>
          </>
        ) : null}
        {tab === "access" ? (
          <>
            <Field
              label="Grant access"
              hint="Groups grant the role to all their members; people not in the workspace are invited from Members & access."
            >
              {() => (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-[260px] flex-1">
                    <Picker
                      aria-label="Person or group"
                      items={pickItems}
                      value={pick}
                      onValueChange={(id) => setPick(id)}
                      placeholder="Person or group…"
                      searchPlaceholder="Search groups and people…"
                      mono={false}
                      footer={{
                        label: "Invite someone new to the workspace",
                        onSelect: () =>
                          navigate({
                            to: "/w/$workspace/$section",
                            params: { workspace, section: "members" },
                          }),
                      }}
                    />
                  </div>
                  <SegmentedControl
                    aria-label="Role"
                    value={role}
                    onValueChange={(v) => setRole(v as ProjectRole)}
                    options={[
                      { value: "viewer", label: "Viewer" },
                      { value: "developer", label: "Developer" },
                      { value: "admin", label: "Admin" },
                    ]}
                  />
                  <Button variant="primary" size="sm" onClick={grant}>
                    Grant
                  </Button>
                </div>
              )}
            </Field>
            <div className="flex flex-col gap-1">
              <div className="flex items-center text-xs text-fg-subtle">
                <span className="font-medium text-fg">Current access</span>
                <span className="flex-1" />
                {project.inheritedAdmins} owners and admins inherit Admin
              </div>
              {d.grants.length === 0 ? (
                <p className="py-4 text-center text-sm text-fg-subtle">
                  Only workspace Owners and Admins can reach this project.
                </p>
              ) : (
                <ul className="divide-y divide-border-subtle rounded-md border border-border">
                  {[...d.grants]
                    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "group" ? -1 : 1))
                    .map((g) => (
                      <li key={g.id} className="flex items-center gap-2.5 px-3 py-2">
                        {g.kind === "group" ? (
                          <span className="flex size-6 items-center justify-center rounded-sm bg-surface-inset text-2xs font-semibold">
                            G
                          </span>
                        ) : (
                          <Avatar
                            initials={g.name.slice(0, 2).toUpperCase()}
                            name={g.name}
                            size={24}
                          />
                        )}
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm font-medium">{g.name}</span>
                          <span className="truncate text-xs text-fg-subtle">{g.sub}</span>
                        </span>
                        <SegmentedControl
                          aria-label={`Role for ${g.name}`}
                          value={g.role}
                          onValueChange={(v) => setRoleOf(g.id, v as ProjectRole)}
                          options={[
                            { value: "viewer", label: "Viewer" },
                            { value: "developer", label: "Developer" },
                            { value: "admin", label: "Admin" },
                          ]}
                        />
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Remove ${g.name}`}
                          onClick={() =>
                            setD({ ...d, grants: d.grants.filter((x) => x.id !== g.id) })
                          }
                        >
                          <X className="size-3.5" aria-hidden />
                        </Button>
                      </li>
                    ))}
                </ul>
              )}
            </div>
          </>
        ) : null}
        {tab === "danger" ? (
          <section className="flex flex-col gap-2 rounded-md border border-err-border p-3">
            <span className="font-medium text-err-fg">Delete project</span>
            <p className="text-xs text-fg-muted">
              Removes jobs, run history, logs and artifacts. The repository and connections are
              untouched.
            </p>
            {confirm ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>
                  Type <span className="font-mono">{project.slug}</span>
                </span>
                <Input
                  mono
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  className="w-[200px]"
                  aria-label="Confirm project id"
                />
                <Button
                  variant="danger"
                  disabled={typed !== project.slug}
                  onClick={() =>
                    act.mutate(
                      { action: "delete", ids: [project.slug] },
                      {
                        onSuccess: () => {
                          toast(`Deleted ${project.slug}`);
                          onClose();
                        },
                      },
                    )
                  }
                >
                  Delete permanently
                </Button>
                <Button onClick={() => setConfirm(false)}>Cancel</Button>
              </div>
            ) : (
              <div>
                <Button variant="danger" onClick={() => setConfirm(true)}>
                  Delete…
                </Button>
              </div>
            )}
          </section>
        ) : null}
      </div>
    </DrawerContent>
  );
}
