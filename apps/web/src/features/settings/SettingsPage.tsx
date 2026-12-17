import {
  BASE_TOKEN_SCOPE,
  type ProjectSettingsPage as Data,
  DBT_LINE_ORDER,
  PROJECT_TOKEN_SCOPES,
  TOKEN_EXPIRY_DAYS,
} from "@starfield/contracts";
import {
  Badge,
  Button,
  Card,
  Chip,
  cn,
  Dialog,
  DialogContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  Input,
  PageHeader,
  SegmentedControl,
  SwitchRow,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  toast,
} from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { claudeCommand, mcpUrl } from "@/features/agents/connect";
import { Avatar } from "@/features/shared/Avatar";
import { MemberPicker, TeamPicker } from "@/features/shared/pickers";
import { useProjectNav } from "@/features/shell/useProjectNav";
import {
  projectSettingsGeneralQuery,
  projectSettingsMembersQuery,
  projectSettingsQuery,
  projectSettingsTokensQuery,
  useProjectSettingsAction,
} from "@/lib/api/queries";
import { dbtLineHint, dbtLineLabel } from "@/lib/dbt";
import { useCanAdmin } from "@/lib/role";

export type SettingsTab = "general" | "members" | "notifications" | "tokens" | "danger";
// General, members, tokens and the danger zone all post `/settings/actions` actions ("save_general",
// "add_member", "set_role", "remove_member", "revoke_invite", "create_token", "revoke_token",
// "pause", "resume", "delete") that projectSettings.ts refuses unless `projectRole === "admin"`.
// Notifications posts "set_notification", which is not on that admin-only list — any project
// member may set their own prefs — so it is the one tab a non-admin keeps.
const adminOnlyTabs = new Set<SettingsTab>(["general", "members", "tokens", "danger"]);
const allTabs: { id: SettingsTab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "members", label: "Members" },
  { id: "notifications", label: "Notifications" },
  { id: "tokens", label: "API tokens" },
  { id: "danger", label: "Danger zone" },
];
const roleDesc: Record<string, string> = {
  admin: "Everything, including billing and members",
  developer: "Run, edit jobs, manage tests",
  viewer: "Read runs, issues and lineage",
  service: "API only, no UI login",
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function SettingsPage({
  workspace,
  project,
  tab,
  onTab,
}: {
  workspace: string;
  project: string;
  tab: SettingsTab;
  onTab: (t: SettingsTab) => void;
}) {
  const { data } = useSuspenseQuery(projectSettingsQuery(workspace, project));
  const act = useProjectSettingsAction(workspace, project);
  const navigate = useNavigate();
  const go = useProjectNav(workspace, project);
  const goWs = (section: string) =>
    navigate({ to: "/w/$workspace/$section", params: { workspace, section } });
  // A developer and a viewer both keep Notifications only; a hand-typed ?tab=general (or
  // members, tokens, danger) falls back to it, the same way Jobs handles ?mode=edit.
  const canAdmin = useCanAdmin(workspace, project);
  const tabs = canAdmin ? allTabs : allTabs.filter((t) => !adminOnlyTabs.has(t.id));
  const effectiveTab = !canAdmin && adminOnlyTabs.has(tab) ? "notifications" : tab;

  return (
    <>
      <PageHeader
        title="Edit project"
        meta={
          <span className="text-fg-subtle">
            <span className="font-mono">{data.general.slug}</span> · everything about this project,
            in one place
          </span>
        }
      />
      <div className="grid gap-4 md:grid-cols-[200px_1fr]">
        <nav aria-label="Settings sections" className="flex flex-col gap-0.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-current={effectiveTab === t.id ? "page" : undefined}
              onClick={() => onTab(t.id)}
              className={cn(
                "rounded-sm px-2.5 py-1.5 text-left text-base",
                effectiveTab === t.id
                  ? "bg-surface font-medium text-fg shadow-card"
                  : "text-fg-muted hover:text-fg",
              )}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="flex min-w-0 flex-col gap-4">
          {effectiveTab === "general" ? (
            <GeneralTab workspace={workspace} project={project} act={act} />
          ) : null}
          {effectiveTab === "members" ? (
            <MembersTab workspace={workspace} project={project} act={act} goWs={goWs} />
          ) : null}
          {effectiveTab === "notifications" ? (
            <Card title="Notifications">
              <div className="flex flex-col gap-4 px-4 py-4">
                <p className="text-sm">
                  Alert rules decide <strong>which failures</strong> go <strong>where</strong>. They
                  live with Issues so the people triaging can tune them.
                </p>
                <div className="flex gap-2">
                  <Button variant="primary" onClick={() => go("alerts")}>
                    Open alert rules
                  </Button>
                  <Button onClick={() => goWs("channels")}>Manage channels</Button>
                </div>
                <div className="rounded-md border border-border">
                  <div className="border-b border-border-subtle px-3 py-2 text-2xs font-semibold tracking-wider text-fg-subtle uppercase">
                    Personal
                  </div>
                  <SwitchRow
                    label="Email me when a run I triggered fails"
                    description="Only runs started by you"
                    checked={data.notifications.failures}
                    onCheckedChange={(v) =>
                      act.mutate({ action: "set_notification", key: "failures", value: v })
                    }
                  />
                  <SwitchRow
                    label="Daily digest"
                    description={`Open issues and run summary at 08:00 ${data.general.timezone}`}
                    checked={data.notifications.digest}
                    onCheckedChange={(v) =>
                      act.mutate({ action: "set_notification", key: "digest", value: v })
                    }
                  />
                  <SwitchRow
                    label="Slack DM on @mention in issue comments"
                    description="Requires Slack connected in your profile"
                    checked={data.notifications.mentions}
                    onCheckedChange={(v) =>
                      act.mutate({ action: "set_notification", key: "mentions", value: v })
                    }
                  />
                </div>
              </div>
            </Card>
          ) : null}
          {effectiveTab === "tokens" ? (
            <TokensTab workspace={workspace} project={project} act={act} />
          ) : null}
          {effectiveTab === "danger" ? (
            <DangerTab data={data} act={act} onDeleted={() => goWs("projects")} />
          ) : null}
        </div>
      </div>
    </>
  );
}

type Act = ReturnType<typeof useProjectSettingsAction>;

function GeneralTab({ workspace, project, act }: { workspace: string; project: string; act: Act }) {
  const { data } = useSuspenseQuery(projectSettingsGeneralQuery(workspace, project));
  const go = useProjectNav(workspace, project);
  const { general, envVars } = data;
  const [d, setD] = useState(general);
  useEffect(() => setD(general), [general]);
  const dirty = JSON.stringify(d) !== JSON.stringify(general);
  return (
    <>
      <Card title="Project">
        <div className="grid gap-4 px-4 py-4 md:grid-cols-[160px_1fr]">
          <Row label="Name">
            <Input
              mono
              value={d.name}
              onChange={(e) => setD({ ...d, name: e.target.value })}
              className="w-[320px]"
              aria-label="Project name"
            />
          </Row>
          <Row label="Slug" hint="Used in URLs and the API. Changing it breaks existing links.">
            <Input
              mono
              value={d.slug}
              onChange={(e) => setD({ ...d, slug: e.target.value })}
              className="w-[320px]"
              aria-label="Slug"
            />
          </Row>
          <Row label="Description">
            <Textarea
              rows={2}
              value={d.description}
              onChange={(e) => setD({ ...d, description: e.target.value })}
              className="max-w-[480px]"
              aria-label="Description"
            />
          </Row>
          <Row
            label="Owner team"
            hint="from 120 workspace teams · owners get alerts and approve access"
          >
            <div className="max-w-[380px]">
              <TeamPicker
                workspace={workspace}
                value={d.ownerTeamId}
                onChange={(ownerTeamId) => setD({ ...d, ownerTeamId })}
              />
            </div>
          </Row>
          <Row label="dbt version" hint={dbtLineHint(d.dbtVersion)}>
            <div className="flex flex-wrap gap-1.5">
              {DBT_LINE_ORDER.map((v) => (
                <Chip
                  key={v}
                  mono
                  selected={d.dbtVersion === v}
                  onClick={() => setD({ ...d, dbtVersion: v })}
                >
                  {dbtLineLabel(v)}
                </Chip>
              ))}
            </div>
            <button
              type="button"
              onClick={() => go("upgrade")}
              className="w-fit text-left text-xs text-accent-fg hover:underline"
            >
              Testing a newer line? Open the upgrade report
            </button>
          </Row>
          <Row label="Timezone">
            <div className="flex gap-1.5">
              {["UTC", "America/New_York", "Europe/London"].map((v) => (
                <Chip
                  key={v}
                  selected={d.timezone === v}
                  onClick={() => setD({ ...d, timezone: v })}
                >
                  {v}
                </Chip>
              ))}
            </div>
          </Row>
          <Row label="Log retention">
            <div className="flex gap-1.5">
              {(["30d", "90d", "1y"] as const).map((v) => (
                <Chip
                  key={v}
                  mono
                  selected={d.logRetention === v}
                  onClick={() => setD({ ...d, logRetention: v })}
                >
                  {v}
                </Chip>
              ))}
            </div>
          </Row>
          <Row label="Artifacts">
            <SwitchRow
              label="Generate docs and catalog"
              description="After every production run"
              checked={d.artifacts}
              onCheckedChange={(artifacts) => setD({ ...d, artifacts })}
              className="border-0 px-0 py-0"
            />
          </Row>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border-subtle px-4 py-2.5">
          {dirty ? <span className="text-sm text-fg-subtle">Unsaved changes</span> : null}
          <Button
            variant="primary"
            loading={act.isPending}
            onClick={() =>
              dirty
                ? act.mutate(
                    { action: "save_general", general: d },
                    { onSuccess: () => toast.success("Settings saved") },
                  )
                : toast("Nothing to save")
            }
          >
            Save
          </Button>
        </div>
      </Card>
      <Card title="Environment variables">
        <ul className="divide-y divide-border-subtle">
          {envVars.map((v) => (
            <li
              key={v.key}
              className="grid grid-cols-[220px_1fr] items-center gap-3 px-4 py-2 text-sm"
            >
              <span className="font-mono text-xs">{v.key}</span>
              <span className="truncate font-mono text-xs text-fg-muted">
                {v.secret ? <Badge tone="neutral">secret</Badge> : v.value}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <div className="pt-1.5 text-sm font-medium">{label}</div>
      <div className="flex flex-col gap-1">
        {children}
        {hint ? <span className="text-xs text-fg-subtle">{hint}</span> : null}
      </div>
    </>
  );
}

function MembersTab({
  workspace,
  project,
  act,
  goWs,
}: {
  workspace: string;
  project: string;
  act: Act;
  goWs: (s: string) => void;
}) {
  const { data } = useSuspenseQuery(projectSettingsMembersQuery(workspace, project));
  const [pick, setPick] = useState<string | null>(null);
  const [role, setRole] = useState("developer");
  return (
    <Card
      title="Members"
      meta={
        <span className="text-xs">
          {data.members.length} members · {data.pending.length} pending
        </span>
      }
      actions={
        <span className="text-xs text-fg-subtle">
          Members and SSO are managed at the workspace ·{" "}
          <Button variant="link" size="sm" onClick={() => goWs("members")}>
            open Members & access
          </Button>
        </span>
      }
    >
      {data.adminCount > 0 ? (
        <p className="border-b border-border-subtle px-4 py-2 text-xs text-fg-subtle">
          Workspace admins ({data.adminCount}) inherit access ·{" "}
          <Button variant="link" size="sm" onClick={() => goWs("members")}>
            Members & access
          </Button>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-3">
        <div className="w-[360px]">
          <MemberPicker
            workspace={workspace}
            exclude={data.members.map((m) => m.id)}
            value={pick}
            onChange={setPick}
          />
        </div>
        <SegmentedControl
          aria-label="Role"
          value={role}
          onValueChange={setRole}
          options={[
            { value: "viewer", label: "Viewer" },
            { value: "developer", label: "Developer" },
            { value: "admin", label: "Admin" },
          ]}
        />
        <Button
          variant="primary"
          onClick={() => {
            if (!pick) return toast("Pick a workspace member first");
            act.mutate(
              { action: "add_member", memberId: pick, role },
              {
                onSuccess: () => {
                  toast.success(`Added as ${cap(role)}`);
                  setPick(null);
                },
              },
            );
          }}
        >
          Grant
        </Button>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Member</TableHead>
            <TableHead className="w-[140px]">Role</TableHead>
            <TableHead className="w-[120px]">Last active</TableHead>
            <TableHead className="w-[140px]">Auth</TableHead>
            <TableHead className="w-[100px]" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.members.map((m) => (
            <TableRow key={m.id}>
              <TableCell>
                <span className="flex items-center gap-2.5">
                  <Avatar initials={m.initials} name={m.name} size={24} />
                  <span className="flex flex-col">
                    <span className="font-medium">{m.name}</span>
                    <span className="text-xs text-fg-subtle">{m.email}</span>
                  </span>
                </span>
              </TableCell>
              <TableCell>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="flex h-7 items-center gap-1.5 rounded-sm border border-border bg-surface px-2 text-sm hover:border-border-strong"
                    >
                      {cap(m.role)} <ChevronDown className="size-3 text-fg-subtle" aria-hidden />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-[240px]">
                    {["admin", "developer", "viewer", "service"].map((r) => (
                      <DropdownMenuItem
                        key={r}
                        description={roleDesc[r]}
                        onSelect={() =>
                          act.mutate(
                            { action: "set_role", memberId: m.id, role: r },
                            { onSuccess: () => toast.success(`${m.name} is now ${cap(r)}`) },
                          )
                        }
                      >
                        {cap(r)}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </TableCell>
              <TableCell muted>{m.lastActive}</TableCell>
              <TableCell muted>{m.auth}</TableCell>
              <TableCell className="text-right">
                {m.you ? (
                  <span className="text-xs text-fg-subtle">you</span>
                ) : (
                  <Button
                    size="sm"
                    onClick={() =>
                      act.mutate(
                        { action: "remove_member", memberId: m.id },
                        { onSuccess: () => toast(`Removed ${m.name}`) },
                      )
                    }
                  >
                    Remove
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
          {data.pending.map((p) => (
            <TableRow key={p.email} className="bg-surface-subtle text-fg-muted">
              <TableCell>
                <span className="flex flex-col">
                  <span>{p.email}</span>
                  <span className="text-xs text-fg-subtle">{p.when}</span>
                </span>
              </TableCell>
              <TableCell>{p.role}</TableCell>
              <TableCell muted>—</TableCell>
              <TableCell muted>pending</TableCell>
              <TableCell className="text-right">
                <Button
                  size="sm"
                  onClick={() =>
                    act.mutate(
                      { action: "revoke_invite", email: p.email },
                      { onSuccess: () => toast("Invite revoked") },
                    )
                  }
                >
                  Revoke
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}

function TokensTab({ workspace, project, act }: { workspace: string; project: string; act: Act }) {
  const { data } = useSuspenseQuery(projectSettingsTokensQuery(workspace, project));
  const [fresh, setFresh] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  // Every project token holds metrics:read; the others are added to it.
  const [scopes, setScopes] = useState<Set<string>>(() => new Set([BASE_TOKEN_SCOPE]));
  const [expiryDays, setExpiryDays] = useState(90);
  return (
    <Card
      title="API tokens"
      actions={
        <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
          Create token
        </Button>
      }
    >
      {fresh ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-border-subtle bg-accent-subtle px-4 py-3 text-sm">
          <span>Copy this now, it is shown once:</span>
          <code className="rounded-sm bg-surface px-2 py-0.5 font-mono text-xs">{fresh}</code>
          <Button
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(fresh);
              toast.info("Token copied");
            }}
          >
            Copy
          </Button>
          <Button size="sm" onClick={() => setFresh(null)}>
            Done
          </Button>
          <span className="basis-full text-xs text-fg-muted">
            To connect Claude Code:{" "}
            <code className="break-all font-mono">{claudeCommand(fresh)}</code>
          </span>
        </div>
      ) : null}
      <ul className="divide-y divide-border-subtle">
        {data.tokens.map((t) => (
          <li
            key={t.id}
            className="grid grid-cols-[1.2fr_160px_140px_120px_90px] items-center gap-3 px-4 py-2 text-sm"
          >
            <span className="flex flex-col">
              <span className="font-medium">{t.name}</span>
              <span className="font-mono text-xs text-fg-subtle">{t.prefix}</span>
            </span>
            <span className="flex flex-col">
              <span className="font-mono text-xs">{t.scope}</span>
              {t.scope
                .split(" ")
                .every((w) => (PROJECT_TOKEN_SCOPES as readonly string[]).includes(w)) ? null : (
                <span className="text-xs text-fg-subtle">not accepted by any route</span>
              )}
            </span>
            <span className="text-fg-muted">{t.lastUsed}</span>
            <span className="text-fg-muted">{t.expires}</span>
            <span className="text-right">
              <Button
                size="sm"
                onClick={() =>
                  act.mutate(
                    { action: "revoke_token", tokenId: t.id },
                    { onSuccess: () => toast(`Revoked ${t.name}`) },
                  )
                }
              >
                Revoke
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <p className="border-t border-border-subtle px-4 py-3 text-xs text-fg-muted">
        A token lets an agent read this project's metrics, their definitions and whether each can be
        trusted right now (<span className="font-mono">metrics:read</span>), and if you add them,
        its models and lineage (<span className="font-mono">models:read</span>) and its runs and
        failing tests (<span className="font-mono">runs:read</span>), through the MCP server at{" "}
        <span className="font-mono">{mcpUrl()}</span>. Every question it asks is in the audit log.
      </p>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent
          title="Create API token"
          width={440}
          footer={
            <>
              <Button onClick={() => setCreating(false)}>Cancel</Button>
              <Button
                variant="primary"
                disabled={!name.trim()}
                loading={act.isPending}
                onClick={() =>
                  act.mutate(
                    {
                      action: "create_token",
                      tokenName: name,
                      tokenScope: PROJECT_TOKEN_SCOPES.filter((x) => scopes.has(x)).join(" "),
                      tokenExpiryDays: expiryDays,
                    },
                    {
                      onSuccess: (r) => {
                        setFresh(r.token ?? null);
                        setCreating(false);
                        setName("");
                      },
                    },
                  )
                }
              >
                Create token
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4 px-5 py-4">
            <Field label="Name" required>
              {({ id }) => (
                <Input
                  id={id}
                  value={name}
                  placeholder="e.g. Release checker"
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </Field>
            <Field label="Scopes" hint="metrics:read is always included.">
              {() => (
                <div className="flex flex-wrap gap-1.5">
                  {PROJECT_TOKEN_SCOPES.map((s) => (
                    <Chip
                      key={s}
                      mono
                      selected={scopes.has(s)}
                      onClick={() => {
                        if (s === BASE_TOKEN_SCOPE) return;
                        const next = new Set(scopes);
                        if (next.has(s)) next.delete(s);
                        else next.add(s);
                        setScopes(next);
                      }}
                    >
                      {s}
                    </Chip>
                  ))}
                </div>
              )}
            </Field>
            <Field label="Expires in">
              {() => (
                <div className="flex gap-1.5">
                  {TOKEN_EXPIRY_DAYS.map((d) => (
                    <Chip key={d} mono selected={expiryDays === d} onClick={() => setExpiryDays(d)}>
                      {d}d
                    </Chip>
                  ))}
                </div>
              )}
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function DangerTab({ data, act, onDeleted }: { data: Data; act: Act; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState("");
  return (
    <Card title={<span className="text-err-fg">Danger zone</span>} className="border-err-border">
      <div className="flex flex-col divide-y divide-border-subtle">
        <div className="flex items-center gap-4 px-4 py-4">
          <span className="flex flex-1 flex-col">
            <span className="font-medium">Pause all scheduled jobs</span>
            <span className="text-sm text-fg-muted">
              Stops the scheduler for this project. Manual and CI runs still work.
            </span>
          </span>
          <Button
            onClick={() =>
              act.mutate(
                { action: data.schedulerPaused ? "resume" : "pause" },
                {
                  onSuccess: () =>
                    data.schedulerPaused
                      ? toast.success("Scheduler resumed")
                      : toast(`Scheduler paused · ${data.jobsCount} jobs will not run`),
                },
              )
            }
          >
            {data.schedulerPaused ? "Resume scheduler" : "Pause scheduler"}
          </Button>
        </div>
        <div className="flex flex-col gap-3 px-4 py-4">
          <div className="flex items-center gap-4">
            <span className="flex flex-1 flex-col">
              <span className="font-medium">Delete project</span>
              <span className="text-sm text-fg-muted">
                Removes this project only: jobs, run history, logs and artifacts. The workspace, its
                connections and other projects are not touched.
              </span>
            </span>
            {!confirm ? (
              <Button variant="danger" onClick={() => setConfirm(true)}>
                Delete project…
              </Button>
            ) : null}
          </div>
          {confirm ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-err-border bg-err-subtle px-3 py-2 text-sm">
              <span>
                Type <span className="font-mono">{data.general.slug}</span> to confirm
              </span>
              <Input
                mono
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                className="w-[220px]"
                aria-label="Confirm project name"
              />
              <Button
                variant="danger"
                disabled={typed !== data.general.slug}
                loading={act.isPending}
                onClick={() =>
                  act.mutate(
                    { action: "delete" },
                    {
                      onSuccess: () => {
                        toast(`Deleted ${data.general.slug}`);
                        onDeleted();
                      },
                      onError: (e) => toast.error(e.message),
                    },
                  )
                }
              >
                Delete permanently
              </Button>
              <Button
                onClick={() => {
                  setConfirm(false);
                  setTyped("");
                }}
              >
                Cancel
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
