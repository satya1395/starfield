import {
  Badge,
  Button,
  Card,
  Checkbox,
  Chip,
  cn,
  Drawer,
  DrawerContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Field,
  LoadMore,
  PageHeader,
  Picker,
  type PickerItem,
  SearchInput,
  SegmentedControl,
  StatTile,
  StatusDot,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
  Toolbar,
  toast,
} from "@starfield/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, MoreHorizontal, Plus, X } from "lucide-react";
import { Fragment, useState } from "react";
import { Avatar } from "@/features/shared/Avatar";
import { track } from "@/lib/analytics";
import {
  membersGroupsQuery,
  membersOverviewQuery,
  membersPeopleQuery,
  membersRequestsQuery,
  membersRolesQuery,
  membersServiceAccountsQuery,
  useMembersAction,
  workspaceQuery,
} from "@/lib/api/queries";
import { ConfirmDialog } from "./ConfirmDialog";

export type MembersTab = "people" | "groups" | "service" | "requests" | "roles";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const wsRoles: { id: string; label: string; desc: string }[] = [
  { id: "owner", label: "Owner", desc: "Billing, delete workspace, everything below" },
  { id: "admin", label: "Admin", desc: "Manage projects, connections, members" },
  { id: "member", label: "Member", desc: "Access only the projects granted" },
];
const roleSeg = [
  { value: "viewer", label: "Viewer" },
  { value: "developer", label: "Developer" },
  { value: "admin", label: "Admin" },
];

export function WorkspaceMembersPage({
  workspace,
  tab,
  onTab,
  inviting,
  onInviting,
}: {
  workspace: string;
  tab: MembersTab;
  onTab: (t: MembersTab) => void;
  inviting: boolean;
  onInviting: (v: boolean) => void;
}) {
  // Counts only. Each tab below loads its own rows when it is the open tab.
  const { data } = useSuspenseQuery(membersOverviewQuery(workspace));
  const act = useMembersAction(workspace);
  const [filters, setFilters] = useState({ role: "all", status: "active" });
  const setF = (patch: Partial<typeof filters>) => setFilters({ ...filters, ...patch });

  return (
    <>
      <PageHeader
        title="Members & access"
        meta={
          <span className="text-fg-subtle">
            {data.counts.people} people · {data.counts.groups} groups ·{" "}
            {data.counts.serviceAccounts} service accounts · {data.pendingInvites} pending invites
          </span>
        }
        actions={
          <Button variant="primary" onClick={() => onInviting(true)}>
            <Plus className="size-3.5" aria-hidden /> Invite
          </Button>
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Access requests"
          value={data.counts.requests}
          sub={data.counts.requests ? "waiting on a decision" : "none pending"}
          tone={data.counts.requests ? "err" : "default"}
          onClick={() => onTab("requests")}
        />
      </div>
      <Card>
        <Tabs value={tab} onValueChange={(v) => onTab(v as MembersTab)}>
          <div className="flex items-center pr-4">
            <TabsList className="flex-1">
              <TabsTrigger value="people" count={data.counts.people}>
                People
              </TabsTrigger>
              <TabsTrigger value="groups" count={data.counts.groups}>
                Groups
              </TabsTrigger>
              <TabsTrigger value="service" count={data.counts.serviceAccounts}>
                Service accounts
              </TabsTrigger>
              <TabsTrigger
                value="requests"
                count={data.counts.requests}
                countTone={data.counts.requests ? "err" : "neutral"}
              >
                Access requests
              </TabsTrigger>
              <TabsTrigger value="roles" count={data.counts.roles}>
                Roles
              </TabsTrigger>
            </TabsList>
            <span className="text-xs text-fg-subtle">
              Provisioned by Okta SCIM · last sync {data.scimSync}
            </span>
          </div>
        </Tabs>
        {tab === "people" ? (
          <PeopleTab workspace={workspace} filters={filters} setF={setF} act={act} />
        ) : null}
        {tab === "groups" ? <GroupsTab workspace={workspace} act={act} /> : null}
        {tab === "service" ? <ServiceTab workspace={workspace} act={act} /> : null}
        {tab === "requests" ? <RequestsTab workspace={workspace} act={act} /> : null}
        {tab === "roles" ? <RolesTab workspace={workspace} /> : null}
      </Card>
      <Drawer open={inviting} onOpenChange={(o) => !o && onInviting(false)}>
        {inviting ? (
          <InviteDrawer workspace={workspace} onClose={() => onInviting(false)} act={act} />
        ) : null}
      </Drawer>
    </>
  );
}

type Act = ReturnType<typeof useMembersAction>;
type Filters = { role: string; status: string };

function PeopleTab({
  workspace,
  filters,
  setF,
  act,
}: {
  workspace: string;
  filters: Filters;
  setF: (p: Partial<Filters>) => void;
  act: Act;
}) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(20);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [grantProject, setGrantProject] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState<string[] | null>(null);
  // Search, role, status and paging all run in SQL: this is one page, not the whole workspace.
  const { data } = useQuery(
    membersPeopleQuery(workspace, { q, role: filters.role, status: filters.status, limit }),
  );
  // Project slugs come from the shell's cached workspace overview (894 B), not projects-overview.
  const { data: overview } = useQuery(workspaceQuery(workspace));
  const shown = data?.members ?? [];
  const total = data?.total ?? 0;
  const projectItems: PickerItem[] = (overview?.projects ?? []).map((p) => ({
    id: p.slug,
    label: p.slug,
  }));
  const ids = [...selected];
  const deactivate = (targets: string[], label: string) =>
    act.mutate(
      { action: "deactivate", ids: targets },
      {
        onSuccess: () => {
          toast(`Deactivated ${label}`);
          setSelected(new Set());
          setConfirmOff(null);
        },
      },
    );
  return (
    <>
      <Toolbar>
        <SearchInput
          value={q}
          onValueChange={(v) => {
            setQ(v);
            setLimit(20);
          }}
          placeholder="Search name, email, group"
          aria-label="Search people"
          className="w-[220px]"
        />
        <SegmentedControl
          aria-label="Role"
          value={filters.role}
          onValueChange={(v) => setF({ role: v })}
          options={[
            { value: "all", label: "All roles" },
            { value: "owner", label: "Owner" },
            { value: "admin", label: "Admin" },
            { value: "member", label: "Member" },
          ]}
        />
        <SegmentedControl
          aria-label="Status"
          value={filters.status}
          onValueChange={(v) => setF({ status: v })}
          options={[
            { value: "any", label: "Any status" },
            { value: "active", label: "Active" },
            { value: "deprovisioned", label: "Deprovisioned" },
          ]}
        />
        <span className="flex-1" />
        <span className="text-xs text-fg-subtle">
          Showing {shown.length} of {total}
        </span>
      </Toolbar>
      {selected.size ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle bg-accent-subtle px-4 py-2 text-sm">
          <span className="font-medium">{selected.size} selected</span>
          <Button
            size="sm"
            onClick={() =>
              act.mutate(
                { action: "set_role", ids, role: "member" },
                { onSuccess: () => toast.success(`Set ${ids.length} to Member`) },
              )
            }
          >
            Set Member
          </Button>
          <Button
            size="sm"
            onClick={() =>
              act.mutate(
                { action: "set_role", ids, role: "admin" },
                { onSuccess: () => toast.success(`Set ${ids.length} to Admin`) },
              )
            }
          >
            Set Admin
          </Button>
          <div className="w-[200px]">
            <Picker
              aria-label="Grant project"
              items={projectItems}
              value={grantProject}
              onValueChange={(id) => {
                setGrantProject(null);
                if (id)
                  act.mutate(
                    { action: "grant", ids, project: id, role: "viewer" },
                    {
                      onSuccess: () =>
                        toast.success(`Granted Viewer on ${id} to ${ids.length} people`),
                    },
                  );
              }}
              placeholder="Grant project…"
            />
          </div>
          <Button size="sm" onClick={() => setConfirmOff(ids)}>
            Deactivate
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      ) : null}
      {shown.length === 0 ? (
        <EmptyState title="No one matches these filters." />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[36px]">
                <Checkbox
                  aria-label="Select all"
                  checked={selected.size > 0 && selected.size === shown.length}
                  onCheckedChange={(v) =>
                    setSelected(
                      v ? new Set(shown.filter((m) => !m.you).map((m) => m.id)) : new Set(),
                    )
                  }
                />
              </TableHead>
              <TableHead>Member</TableHead>
              <TableHead className="w-[150px]">Workspace role</TableHead>
              <TableHead className="w-[110px]">Identity</TableHead>
              <TableHead className="w-[170px]">Project access</TableHead>
              <TableHead className="w-[100px]">Seat</TableHead>
              <TableHead className="w-[100px]">Last active</TableHead>
              <TableHead className="w-[40px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((m) => {
              const inherited = m.role === "owner" || m.role === "admin";
              return (
                <Fragment key={m.id}>
                  <TableRow
                    clickable
                    selected={open === m.id}
                    onClick={() => setOpen(open === m.id ? null : m.id)}
                    className={cn(m.deprovisioned && "opacity-55")}
                  >
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        aria-label={`Select ${m.name}`}
                        disabled={m.you}
                        checked={selected.has(m.id)}
                        onCheckedChange={(v) =>
                          setSelected((s) => {
                            const n = new Set(s);
                            if (v) n.add(m.id);
                            else n.delete(m.id);
                            return n;
                          })
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <span className="flex items-center gap-2.5">
                        <Avatar initials={m.initials} name={m.name} size={24} />
                        <span className="flex min-w-0 flex-col">
                          <span className="flex items-center gap-1.5 font-medium">
                            {m.name}
                            {m.you ? <Badge tone="accent">You</Badge> : null}
                            {m.deprovisioned ? <Badge>Deprovisioned</Badge> : null}
                          </span>
                          <span className="truncate text-xs text-fg-subtle">
                            {m.email} · {m.groups.length ? m.groups.join(", ") : "no groups"}
                          </span>
                        </span>
                      </span>
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            disabled={m.you}
                            className="flex h-7 items-center gap-1.5 rounded-sm border border-border bg-surface px-2 text-sm hover:border-border-strong disabled:opacity-60"
                          >
                            {cap(m.role)}{" "}
                            <ChevronDown className="size-3 text-fg-subtle" aria-hidden />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-[260px]">
                          {wsRoles.map((r) => (
                            <DropdownMenuItem
                              key={r.id}
                              description={r.desc}
                              onSelect={() =>
                                act.mutate(
                                  { action: "set_role", ids: [m.id], role: r.id },
                                  { onSuccess: () => toast.success(`${m.name} is now ${r.label}`) },
                                )
                              }
                            >
                              {r.label}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col">
                        <span className="flex items-center gap-1.5">
                          <StatusDot
                            status={
                              m.identity === "okta" || m.identity === "sso"
                                ? "ok"
                                : m.identity === "local"
                                  ? "warn"
                                  : "neutral"
                            }
                          />{" "}
                          {cap(m.identity)}
                        </span>
                        <span className={cn("text-xs", m.mfa ? "text-fg-subtle" : "text-err-fg")}>
                          {m.mfa ? "MFA on" : "MFA off"}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      {inherited ? (
                        <span className="rounded-pill bg-surface-inset px-2 text-xs">
                          all projects
                        </span>
                      ) : (
                        <span className="text-sm">{m.grants.length} direct</span>
                      )}
                    </TableCell>
                    <TableCell muted>
                      {m.seat === "viewer" ? "Viewer (free)" : cap(m.seat)}
                    </TableCell>
                    <TableCell muted>{m.lastActive}</TableCell>
                    <TableCell>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="Details"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpen(open === m.id ? null : m.id);
                        }}
                      >
                        <MoreHorizontal className="size-4" aria-hidden />
                      </Button>
                    </TableCell>
                  </TableRow>
                  {open === m.id ? (
                    <tr className="border-b border-border-subtle bg-surface-subtle">
                      <td colSpan={8} className="px-4 py-3 pl-12">
                        <div className="grid gap-6 md:grid-cols-2">
                          <section className="flex flex-col gap-2">
                            <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                              Direct grants
                            </h4>
                            {inherited ? (
                              <span className="text-sm text-fg-muted">
                                Workspace {cap(m.role)} · Admin on every project
                              </span>
                            ) : (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {m.grants.map((g) => (
                                  <span
                                    key={g.project}
                                    className="inline-flex items-center gap-1 rounded-sm border border-border bg-surface pl-2 text-xs"
                                  >
                                    <span className="font-mono">{g.project}</span>
                                    <DropdownMenu>
                                      <DropdownMenuTrigger asChild>
                                        <button
                                          type="button"
                                          className="rounded-sm px-1.5 py-0.5 font-medium hover:bg-hover"
                                        >
                                          {cap(g.role)}
                                        </button>
                                      </DropdownMenuTrigger>
                                      <DropdownMenuContent align="start">
                                        {roleSeg.map((r) => (
                                          <DropdownMenuItem
                                            key={r.value}
                                            onSelect={() =>
                                              act.mutate(
                                                {
                                                  action: "grant",
                                                  ids: [m.id],
                                                  project: g.project,
                                                  role: r.value,
                                                },
                                                {
                                                  onSuccess: () =>
                                                    toast.success(
                                                      `${m.name} is ${r.label} on ${g.project}`,
                                                    ),
                                                },
                                              )
                                            }
                                          >
                                            {r.label}
                                          </DropdownMenuItem>
                                        ))}
                                      </DropdownMenuContent>
                                    </DropdownMenu>
                                    <button
                                      type="button"
                                      aria-label={`Revoke ${g.project}`}
                                      className="px-1 hover:text-err-fg"
                                      onClick={() =>
                                        act.mutate({
                                          action: "revoke_grant",
                                          ids: [m.id],
                                          project: g.project,
                                        })
                                      }
                                    >
                                      <X className="size-3" aria-hidden />
                                    </button>
                                  </span>
                                ))}
                                <div className="w-[190px]">
                                  <Picker
                                    aria-label="Add project"
                                    items={projectItems.filter(
                                      (p) => !m.grants.some((g) => g.project === p.id),
                                    )}
                                    value={null}
                                    onValueChange={(id) =>
                                      id &&
                                      act.mutate({
                                        action: "grant",
                                        ids: [m.id],
                                        project: id,
                                        role: "viewer",
                                      })
                                    }
                                    placeholder="+ Add project"
                                  />
                                </div>
                              </div>
                            )}
                          </section>
                          <section className="flex flex-col gap-2">
                            <h4 className="text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                              Actions
                            </h4>
                            <div className="flex gap-1.5">
                              <Button
                                size="sm"
                                onClick={() =>
                                  navigate({
                                    to: "/w/$workspace/$section",
                                    params: { workspace, section: "audit" },
                                    search: { actor: m.name },
                                  })
                                }
                              >
                                View activity
                              </Button>
                              {!m.you ? (
                                <Button
                                  size="sm"
                                  onClick={() =>
                                    m.deprovisioned
                                      ? act.mutate(
                                          { action: "reactivate", ids: [m.id] },
                                          { onSuccess: () => toast(`Reactivated ${m.name}`) },
                                        )
                                      : setConfirmOff([m.id])
                                  }
                                >
                                  {m.deprovisioned ? "Reactivate" : "Deactivate"}
                                </Button>
                              ) : null}
                            </div>
                          </section>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      )}
      <LoadMore
        shown={shown.length}
        total={total}
        noun="people"
        step={20}
        onMore={() => setLimit((n) => n + 20)}
      />
      <ConfirmDialog
        open={confirmOff !== null}
        onOpenChange={(v) => !v && setConfirmOff(null)}
        title={`Deactivate ${confirmOff?.length ?? 0} ${(confirmOff?.length ?? 0) === 1 ? "person" : "people"}?`}
        description="They keep their row for audit but lose every project grant until reactivated."
        confirmLabel="Deactivate"
        danger
        onConfirm={() =>
          confirmOff &&
          deactivate(
            confirmOff,
            `${confirmOff.length} ${confirmOff.length === 1 ? "person" : "people"}`,
          )
        }
      />
    </>
  );
}

function GroupsTab({ workspace, act }: { workspace: string; act: Act }) {
  const { data: groups = [] } = useQuery(membersGroupsQuery(workspace));
  const { data: overview } = useQuery(workspaceQuery(workspace));
  const [editing, setEditing] = useState<string | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [role, setRole] = useState("viewer");
  const items: PickerItem[] = [
    { id: "all projects", label: "all projects", meta: "every current and future project" },
    ...(overview?.projects ?? []).map((p) => ({ id: p.slug, label: p.slug })),
  ];
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 border-b border-border-subtle bg-surface-subtle px-4 py-2.5 text-sm">
        <span className="flex-1 text-fg-muted">
          Groups come from Okta; membership is read-only here. Map each group to a role per project,
          or to every project.
        </span>
        <Button
          size="sm"
          onClick={() =>
            act.mutate(
              { action: "sync" },
              { onSuccess: () => toast.success("Synced 3 groups from Okta") },
            )
          }
        >
          Sync now
        </Button>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Group</TableHead>
            <TableHead className="w-[80px]">People</TableHead>
            <TableHead>Role mappings</TableHead>
            <TableHead className="w-[130px]" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((g) => (
            <TableRow key={g.id}>
              <TableCell>
                <span className="flex flex-col">
                  <span className="font-medium">{g.name}</span>
                  <span className="font-mono text-xs text-fg-subtle">
                    {g.oktaId} · synced {g.synced}
                  </span>
                </span>
              </TableCell>
              <TableCell mono muted>
                {g.people}
              </TableCell>
              <TableCell>
                <span className="flex flex-wrap items-center gap-1.5">
                  {g.mappings.map((m) => (
                    <Chip
                      key={m.project}
                      mono
                      onRemove={() =>
                        act.mutate({ action: "remove_mapping", groupId: g.id, project: m.project })
                      }
                    >
                      {m.project} · {cap(m.role)}
                    </Chip>
                  ))}
                  {editing === g.id ? (
                    <span className="flex items-center gap-1.5">
                      <span className="w-[180px]">
                        <Picker
                          aria-label="Project"
                          items={items.filter((i) => !g.mappings.some((m) => m.project === i.id))}
                          value={project}
                          onValueChange={(id) => setProject(id)}
                          placeholder="Add mapping"
                        />
                      </span>
                      <SegmentedControl
                        aria-label="Role"
                        value={role}
                        onValueChange={setRole}
                        options={roleSeg}
                      />
                      <Button
                        size="sm"
                        disabled={!project}
                        onClick={() => {
                          if (project)
                            act.mutate({ action: "add_mapping", groupId: g.id, project, role });
                          setProject(null);
                        }}
                      >
                        Add
                      </Button>
                    </span>
                  ) : null}
                </span>
              </TableCell>
              <TableCell className="text-right">
                <Button size="sm" onClick={() => setEditing(editing === g.id ? null : g.id)}>
                  {editing === g.id ? "Done" : "Edit mappings"}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

function ServiceTab({ workspace, act }: { workspace: string; act: Act }) {
  const { data: accounts = [] } = useQuery(membersServiceAccountsQuery(workspace));
  return (
    <>
      <div className="flex items-center gap-3 border-b border-border-subtle bg-surface-subtle px-4 py-2.5 text-sm">
        <span className="flex-1 text-fg-muted">
          Non-human identities with API tokens. They never log in and do not use seats.
        </span>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Account</TableHead>
            <TableHead className="w-[170px]">Owner</TableHead>
            <TableHead className="w-[70px]">Tokens</TableHead>
            <TableHead className="w-[170px]">Scopes</TableHead>
            <TableHead className="w-[100px]">Last used</TableHead>
            <TableHead className="w-[150px]" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {accounts.map((sa) => (
            <TableRow key={sa.id} className={cn(!sa.enabled && "opacity-55")}>
              <TableCell>
                <span className="flex flex-col">
                  <span className="font-mono text-sm font-medium">{sa.name}</span>
                  <span className="text-xs text-fg-subtle">{sa.description}</span>
                </span>
              </TableCell>
              <TableCell muted>{sa.owner}</TableCell>
              <TableCell mono muted>
                {sa.tokens}
              </TableCell>
              <TableCell mono muted>
                {sa.scopes}
              </TableCell>
              <TableCell muted>{sa.lastUsed}</TableCell>
              <TableCell className="text-right">
                <span className="inline-flex gap-1">
                  <Button
                    size="sm"
                    onClick={() =>
                      act.mutate(
                        { action: "toggle_sa", saId: sa.id },
                        {
                          onSuccess: () =>
                            toast(`${sa.enabled ? "Disabled" : "Enabled"} ${sa.name}`),
                        },
                      )
                    }
                  >
                    {sa.enabled ? "Disable" : "Enable"}
                  </Button>
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

function RequestsTab({ workspace, act }: { workspace: string; act: Act }) {
  const { data: requests = [] } = useQuery(membersRequestsQuery(workspace));
  const eligible = requests.filter((r) => !r.external && r.role !== "admin");
  return (
    <>
      <div className="flex items-center gap-3 border-b border-border-subtle bg-surface-subtle px-4 py-2.5 text-sm">
        <span className="flex-1 text-fg-muted">
          Requests from the "Request access" button on projects. Project owners and workspace admins
          can approve.
        </span>
        <Button
          size="sm"
          onClick={() => {
            if (eligible.length === 0) {
              toast("Nothing eligible: external or Admin requests need a manual decision");
              return;
            }
            for (const r of eligible)
              act.mutate({ action: "approve", requestId: r.id, role: r.role });
          }}
        >
          Approve all eligible
        </Button>
      </div>
      {requests.length === 0 ? (
        <EmptyState title="No pending requests." />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Requester</TableHead>
              <TableHead className="w-[170px]">Project</TableHead>
              <TableHead className="w-[90px]">Role</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead className="w-[100px]">Requested</TableHead>
              <TableHead className="w-[260px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {requests.map((r) => (
              <TableRow key={r.id}>
                <TableCell>
                  <span className="flex flex-col">
                    <span className="font-medium">{r.requester}</span>
                    <span className="text-xs text-fg-subtle">
                      {r.email} · {r.team}
                    </span>
                  </span>
                </TableCell>
                <TableCell mono muted>
                  {r.project}
                </TableCell>
                <TableCell>
                  <Badge tone={r.role === "admin" ? "warn" : "neutral"}>{cap(r.role)}</Badge>
                </TableCell>
                <TableCell muted>{r.reason}</TableCell>
                <TableCell muted>{r.when}</TableCell>
                <TableCell className="text-right">
                  <span className="inline-flex gap-1">
                    {r.role !== "viewer" ? (
                      <Button
                        size="sm"
                        onClick={() =>
                          act.mutate(
                            { action: "approve", requestId: r.id, role: "viewer" },
                            {
                              onSuccess: () =>
                                toast.success(`Approved ${r.requester} as Viewer on ${r.project}`),
                            },
                          )
                        }
                      >
                        Approve as Viewer
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        act.mutate(
                          { action: "approve", requestId: r.id, role: r.role },
                          {
                            onSuccess: () =>
                              toast.success(
                                `Approved ${r.requester} as ${cap(r.role)} on ${r.project}`,
                              ),
                          },
                        )
                      }
                    >
                      Approve
                    </Button>
                    <Button
                      size="sm"
                      onClick={() =>
                        act.mutate(
                          { action: "deny", requestId: r.id },
                          { onSuccess: () => toast(`Denied ${r.requester}`) },
                        )
                      }
                    >
                      Deny
                    </Button>
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

function RolesTab({ workspace }: { workspace: string }) {
  const { data: roles = [] } = useQuery(membersRolesQuery(workspace));
  return (
    <>
      <div className="flex items-center gap-3 border-b border-border-subtle bg-surface-subtle px-4 py-2.5 text-sm">
        <span className="flex-1 text-fg-muted">
          These four roles are the ones the platform enforces. Workspace roles apply everywhere;
          project roles are granted per project.
        </span>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[200px]">Role</TableHead>
            <TableHead className="w-[110px]">Scope</TableHead>
            <TableHead>Permissions</TableHead>
            <TableHead className="w-[90px]">Assigned</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {roles.map((r) => (
            <TableRow key={r.id}>
              <TableCell>
                <span className="flex items-center gap-1.5 font-medium">
                  {r.name}
                  {r.custom ? <Badge tone="accent">Custom</Badge> : null}
                </span>
              </TableCell>
              <TableCell muted>{r.scope}</TableCell>
              <TableCell>
                <span className="flex flex-wrap gap-1">
                  {r.permissions.map((p) => (
                    <span
                      key={p}
                      className="rounded-sm bg-surface-inset px-1.5 py-0.5 font-mono text-xs"
                    >
                      {p}
                    </span>
                  ))}
                </span>
              </TableCell>
              <TableCell mono muted>
                {r.assigned}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

function InviteDrawer({
  workspace,
  onClose,
  act,
}: {
  workspace: string;
  onClose: () => void;
  act: Act;
}) {
  const { data: overview } = useQuery(workspaceQuery(workspace));
  const [text, setText] = useState("");
  const [role, setRole] = useState("member");
  const [project, setProject] = useState<string | null>(null);
  const emails = text
    .split(/[\n,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);
  const invalid = emails.filter((e) => !/^[^@\s]+@[^@\s]+$/.test(e));
  const valid = emails.filter((e) => !invalid.includes(e));
  const domain = valid[0]?.split("@")[1] ?? "";
  // "External" means a different domain from the first address entered, not a hard-coded one.
  const external = valid.filter((e) => !e.endsWith(`@${domain}`)).length;
  return (
    <DrawerContent
      title="Invite people"
      width={520}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={valid.length === 0 || invalid.length > 0}
            onClick={() =>
              act.mutate(
                { action: "invite", emails: valid, role, project: project ?? undefined },
                {
                  onSuccess: () => {
                    toast.success(`Sent ${valid.length} invite${valid.length === 1 ? "" : "s"}`);
                    track("invite_sent", { workspace, count: valid.length });
                    onClose();
                  },
                },
              )
            }
          >
            Send {valid.length || ""} invite{valid.length === 1 ? "" : "s"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 px-5 py-4">
        <p className="rounded-md border border-border bg-surface-subtle px-3 py-2 text-xs text-fg-muted">
          People in a mapped Okta group get access automatically. Invites are for anyone outside
          those groups; each address receives a 7-day link.
        </p>
        <Field
          label="Email addresses"
          hint={
            emails.length === 0
              ? "No addresses yet"
              : invalid.length
                ? `${invalid.length} invalid: ${invalid.join(", ")}`
                : `${valid.length} valid · ${external} external (7-day link, Viewer seat)`
          }
          error={invalid.length ? "Fix the invalid addresses" : undefined}
        >
          {({ id }) => (
            <Textarea
              id={id}
              rows={4}
              value={text}
              placeholder="one per line, or paste a list"
              onChange={(e) => setText(e.target.value)}
            />
          )}
        </Field>
        <Field label="Workspace role">
          {() => (
            <SegmentedControl
              aria-label="Workspace role"
              value={role}
              onValueChange={setRole}
              options={[
                { value: "member", label: "Member" },
                { value: "admin", label: "Admin" },
              ]}
            />
          )}
        </Field>
        <Field
          label="Project access"
          hint="Optional · grants Viewer on the chosen project; owners can raise it later."
        >
          {() => (
            <Picker
              aria-label="Project"
              items={(overview?.projects ?? []).map((p) => ({ id: p.slug, label: p.slug }))}
              value={project}
              onValueChange={(id) => setProject(id)}
              placeholder="Project (optional)…"
            />
          )}
        </Field>
        <p className="text-sm text-fg-muted">
          Seat:{" "}
          {role === "admin"
            ? `${valid.length} × Developer seat`
            : `${valid.length} × Viewer (free) until granted Developer on a project`}
        </p>
      </div>
    </DrawerContent>
  );
}
