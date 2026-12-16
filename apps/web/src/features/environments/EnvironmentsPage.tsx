import type { EnvironmentConfig, EnvironmentInput } from "@starfield/contracts";
import {
  Banner,
  Button,
  Card,
  Chip,
  ConnectionStatus,
  cn,
  Dialog,
  DialogContent,
  Field,
  Input,
  PageHeader,
  StatusDot,
  SwitchRow,
  toast,
  WarehouseMark,
} from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, Play } from "lucide-react";
import { useState } from "react";
import { ConnectionPicker } from "@/features/shared/pickers";
import { environmentsQuery, useEnvironmentsAction, useSaveEnvironment } from "@/lib/api/queries";
import { useCanAdmin } from "@/lib/role";

export function EnvironmentsPage({ workspace, project }: { workspace: string; project: string }) {
  const { data } = useSuspenseQuery(environmentsQuery(workspace, project));
  const act = useEnvironmentsAction(workspace, project);
  // Adding, editing, testing and deleting environments all need requireProjectRole "admin" on
  // the API (projectSettings.ts /environments routes); a developer and a viewer both only read.
  const canAdmin = useCanAdmin(workspace, project);
  const navigate = useNavigate();
  // Collapsed on load: opening a row is what pulls in the connection picker's payload.
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const goConnections = () =>
    navigate({ to: "/w/$workspace/$section", params: { workspace, section: "connections" } });
  const warning = data.inUse.find((c) => c.warning);

  return (
    <>
      <PageHeader
        title="Environments"
        meta={
          <span className="text-fg-subtle">
            Each environment picks one of the workspace's connections · credentials never live in
            the project
          </span>
        }
        actions={
          canAdmin ? (
            <Button
              loading={data.inUse.some((c) => c.testing)}
              onClick={() =>
                act.mutate(
                  { action: "test_all" },
                  { onSuccess: () => toast.info("Testing every connection this project uses…") },
                )
              }
            >
              <Play className="size-3.5" aria-hidden />{" "}
              {data.inUse.some((c) => c.testing) ? "Testing…" : "Test connections"}
            </Button>
          ) : undefined
        }
      />
      {warning ? (
        <Banner
          tone="warn"
          action={
            <Button variant="link" size="sm" onClick={goConnections}>
              Open connection
            </Button>
          }
        >
          <strong>{warning.name}</strong> {warning.keyLine.toLowerCase()}. Rotate it from Workspace
          → Connections; every project using it picks up the new key with no run interruption.
        </Banner>
      ) : null}
      <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
        <Card
          title="Environments"
          meta={
            <span className="text-xs">
              targets jobs can run against · the CI environment comes with the project and is not
              counted in your plan
            </span>
          }
          actions={
            canAdmin ? (
              <Button variant="link" size="sm" onClick={() => setAdding(true)}>
                + Add environment
              </Button>
            ) : undefined
          }
        >
          <ul className="divide-y divide-border-subtle">
            {data.environments.map((e) => (
              <EnvironmentRow
                key={e.id}
                env={e}
                connectionStatus={
                  data.inUse.find((c) => c.connectionId === e.connectionId)?.status ?? "never"
                }
                workspace={workspace}
                project={project}
                open={open === e.id}
                onToggle={() => setOpen(open === e.id ? null : e.id)}
                canAdmin={canAdmin}
              />
            ))}
          </ul>
        </Card>
        <Card
          title="Connections in use"
          meta={
            <span className="text-xs">
              {data.inUse.length} of {data.workspaceConnections} workspace connections
            </span>
          }
          actions={
            <Button variant="link" size="sm" onClick={goConnections}>
              Browse all in workspace
            </Button>
          }
        >
          <ul className="divide-y divide-border-subtle">
            {data.inUse.map((c) => (
              <li key={c.connectionId} className="flex items-start gap-3 px-4 py-3">
                <WarehouseMark
                  warehouse={c.type}
                  motherduck={c.type === "DuckDB" && c.meta.startsWith("md:")}
                  size="lg"
                />
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
                  onClick={() =>
                    navigate({
                      to: "/w/$workspace/$section",
                      params: { workspace, section: "connections" },
                      search: { connection: c.connectionId },
                    })
                  }
                >
                  <span className="flex items-center gap-2">
                    <span className="font-mono text-sm font-semibold hover:underline">
                      {c.name}
                    </span>
                    <span className="text-xs text-fg-subtle">used by {c.usedBy}</span>
                  </span>
                  <span className="truncate font-mono text-xs text-fg-subtle">{c.meta}</span>
                  <span
                    className={cn(
                      "truncate text-xs",
                      c.status === "failed"
                        ? "text-err-fg"
                        : c.warning
                          ? "text-err-fg"
                          : "text-fg-subtle",
                    )}
                  >
                    {c.testing ? "Testing…" : c.lastTest}
                    {c.keyLine !== "No expiry" ? ` · ${c.keyLine}` : ""}
                  </span>
                </button>
                <ConnectionStatus
                  status={c.testing ? "testing" : c.status === "never" ? "untested" : c.status}
                />
                {canAdmin ? (
                  <Button
                    size="sm"
                    disabled={c.testing}
                    onClick={() => act.mutate({ action: "test", connectionId: c.connectionId })}
                  >
                    Test
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <AddEnvironmentDialog
        open={adding}
        onClose={() => setAdding(false)}
        workspace={workspace}
        project={project}
      />
    </>
  );
}

function EnvironmentRow({
  env,
  workspace,
  project,
  connectionStatus,
  open,
  onToggle,
  canAdmin,
}: {
  env: EnvironmentConfig;
  /** Health of the connection this environment builds through (from the Connections card). */
  connectionStatus: "connected" | "failed" | "never";
  workspace: string;
  project: string;
  open: boolean;
  onToggle: () => void;
  canAdmin: boolean;
}) {
  const save = useSaveEnvironment(workspace, project);
  const act = useEnvironmentsAction(workspace, project);
  const [d, setD] = useState<EnvironmentInput>({
    name: env.name,
    kind: env.kind,
    connectionId: env.connectionId,
    schema: env.schema,
    contributesToLineage: env.contributesToLineage,
    size: env.size,
    threads: env.threads,
  });
  const dirty =
    d.connectionId !== env.connectionId ||
    d.schema !== env.schema ||
    d.size !== env.size ||
    d.threads !== env.threads ||
    d.contributesToLineage !== env.contributesToLineage;
  // The dot is the health of the environment's connection: green when its last test passed,
  // red when it failed, grey when it was never tested. Never activity (a spinning dot on the
  // CI row read as something stuck), and never a colour by kind (grey read as broken).
  const dot =
    connectionStatus === "connected" ? "ok" : connectionStatus === "failed" ? "err" : "neutral";
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <li className={cn(open && "bg-surface-subtle")}>
      <div className="flex items-center gap-3 px-4 py-2.5 hover:bg-hover">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
        >
          <ChevronRight
            className={cn(
              "size-4 shrink-0 text-fg-subtle transition-transform",
              open && "rotate-90",
            )}
            aria-hidden
          />
          <StatusDot status={dot} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium">{env.name}</span>
            <span className="truncate font-mono text-xs text-fg-subtle">
              {env.connectionName} · {env.database}.{env.schema} · {env.size} · {env.threads}{" "}
              threads
              {env.contributesToLineage ? "" : " · no lineage"}
            </span>
          </span>
          <span className="text-xs text-fg-subtle">{env.jobs} jobs</span>
        </button>
        {canAdmin ? (
          <Button size="sm" onClick={() => !open && onToggle()}>
            Edit
          </Button>
        ) : null}
      </div>
      {open && canAdmin ? (
        <div className="flex flex-col gap-3 px-4 pt-1 pb-4">
          <Field label="Connection" hint="Browse or add connections in the workspace">
            {() => (
              <ConnectionPicker
                workspace={workspace}
                value={d.connectionId}
                onChange={(connectionId) => setD({ ...d, connectionId })}
              />
            )}
          </Field>
          {env.role ? (
            <Field label="Role" hint="Set on the connection; runs here use it">
              {() => <span className="font-mono text-sm">{env.role}</span>}
            </Field>
          ) : null}
          <Field label="Target schema">
            {({ id }) => (
              <Input
                id={id}
                mono
                value={d.schema}
                onChange={(e) => setD({ ...d, schema: e.target.value })}
                className="w-[260px]"
              />
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Warehouse size">
              {() => (
                <div className="flex gap-1.5">
                  {(["XS", "S", "M", "L"] as const).map((s) => (
                    <Chip
                      key={s}
                      mono
                      selected={d.size === s}
                      onClick={() => setD({ ...d, size: s })}
                    >
                      {s}
                    </Chip>
                  ))}
                </div>
              )}
            </Field>
            <Field label="Threads">
              {() => (
                <div className="flex gap-1.5">
                  {[4, 8, 12, 16].map((n) => (
                    <Chip
                      key={n}
                      mono
                      selected={d.threads === n}
                      onClick={() => setD({ ...d, threads: n })}
                    >
                      {n}
                    </Chip>
                  ))}
                </div>
              )}
            </Field>
          </div>
          <SwitchRow
            label="Contributes to lineage"
            description="Runs here update the project's models and lineage. Turn it off for an environment that tests another dbt line."
            checked={d.contributesToLineage}
            disabled={env.kind === "production"}
            onCheckedChange={(v) => setD({ ...d, contributesToLineage: v })}
          />
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={!dirty}
              loading={save.isPending}
              onClick={() =>
                save.mutate(
                  { id: env.id, input: d },
                  {
                    onSuccess: (e) =>
                      toast.success(
                        `Saved ${e.name} · ${e.connectionName}, ${e.size}, ${e.threads} threads`,
                      ),
                  },
                )
              }
            >
              Save environment
            </Button>
            <span className="text-xs text-fg-subtle">
              {dirty ? "Unsaved changes" : "Applies to the next run"}
            </span>
            <span className="flex-1" />
            {env.kind !== "production" ? (
              <>
                <Button
                  size="sm"
                  onClick={() =>
                    act.mutate(
                      { action: "set_production", id: env.id },
                      {
                        onSuccess: () =>
                          toast.success(`${env.name} is now the production environment`),
                      },
                    )
                  }
                >
                  Set as production
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-err-fg"
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete
                </Button>
                <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
                  <DialogContent
                    title={`Delete ${env.name}?`}
                    width={460}
                    footer={
                      <>
                        <Button onClick={() => setConfirmDelete(false)}>Keep it</Button>
                        <Button
                          variant="danger"
                          loading={act.isPending}
                          onClick={() =>
                            act.mutate(
                              { action: "delete", id: env.id },
                              {
                                onSuccess: () => {
                                  setConfirmDelete(false);
                                  toast.success(
                                    env.jobs > 0
                                      ? `Deleted ${env.name} with ${env.jobs} job${env.jobs === 1 ? "" : "s"}`
                                      : `Deleted ${env.name}`,
                                  );
                                },
                                onError: (e) => toast.error(e.message),
                              },
                            )
                          }
                        >
                          Delete environment
                          {env.jobs > 0 ? ` and ${env.jobs} job${env.jobs === 1 ? "" : "s"}` : ""}
                        </Button>
                      </>
                    }
                  >
                    <div className="flex flex-col gap-3 px-5 py-4">
                      <p className="text-sm text-fg">
                        This permanently deletes the <span className="font-medium">{env.name}</span>{" "}
                        environment together with:
                      </p>
                      <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
                        <li>
                          {env.jobs === 0
                            ? "no jobs (none are configured for it)"
                            : `${env.jobs} job${env.jobs === 1 ? "" : "s"} configured for it`}
                        </li>
                        <li>every run recorded here, including logs and artifacts</li>
                      </ul>
                      <p className="text-xs text-fg-subtle">
                        The warehouse and the schema{" "}
                        <span className="font-mono text-fg-muted">
                          {env.database ? `${env.database}.` : ""}
                          {env.schema}
                        </span>{" "}
                        are not touched. This cannot be undone.
                      </p>
                    </div>
                  </DialogContent>
                </Dialog>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

function AddEnvironmentDialog({
  open,
  onClose,
  workspace,
  project,
}: {
  open: boolean;
  onClose: () => void;
  workspace: string;
  project: string;
}) {
  const save = useSaveEnvironment(workspace, project);
  const [d, setD] = useState<EnvironmentInput>({
    name: "",
    kind: "custom",
    connectionId: "",
    schema: "",
    contributesToLineage: true,
    size: "XS",
    threads: 4,
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Add environment"
        width={520}
        footer={
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!d.name.trim() || !d.schema.trim() || !d.connectionId}
              loading={save.isPending}
              onClick={() =>
                save.mutate(
                  { id: null, input: d },
                  {
                    onSuccess: (e) => {
                      toast.success(`Added ${e.name}`);
                      onClose();
                    },
                  },
                )
              }
            >
              Add environment
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4 px-5 py-4">
          <Field label="Name" required>
            {({ id }) => (
              <Input
                id={id}
                value={d.name}
                placeholder="e.g. QA"
                onChange={(e) => setD({ ...d, name: e.target.value })}
              />
            )}
          </Field>
          <Field label="Kind">
            {() => (
              <div className="flex gap-1.5">
                {(["staging", "ci", "custom"] as const).map((k) => (
                  <Chip key={k} selected={d.kind === k} onClick={() => setD({ ...d, kind: k })}>
                    {k}
                  </Chip>
                ))}
              </div>
            )}
          </Field>
          <Field label="Connection" required>
            {() => (
              <ConnectionPicker
                workspace={workspace}
                value={d.connectionId}
                onChange={(connectionId) => setD({ ...d, connectionId })}
              />
            )}
          </Field>
          <Field label="Target schema" required>
            {({ id }) => (
              <Input
                id={id}
                mono
                value={d.schema}
                placeholder="ANALYTICS_QA"
                onChange={(e) => setD({ ...d, schema: e.target.value })}
              />
            )}
          </Field>
          <Field label="Warehouse size">
            {() => (
              <div className="flex gap-1.5">
                {(["XS", "S", "M", "L"] as const).map((s) => (
                  <Chip
                    key={s}
                    mono
                    selected={d.size === s}
                    onClick={() => setD({ ...d, size: s })}
                  >
                    {s}
                  </Chip>
                ))}
              </div>
            )}
          </Field>
          <Field label="Threads">
            {() => (
              <div className="flex gap-1.5">
                {[4, 8, 12, 16].map((n) => (
                  <Chip
                    key={n}
                    mono
                    selected={d.threads === n}
                    onClick={() => setD({ ...d, threads: n })}
                  >
                    {n}
                  </Chip>
                ))}
              </div>
            )}
          </Field>
          <SwitchRow
            label="Contributes to lineage"
            description="Runs here update the project's models and lineage. Turn it off for an environment that tests another dbt line."
            checked={d.contributesToLineage}
            disabled={d.kind === "production"}
            onCheckedChange={(v) => setD({ ...d, contributesToLineage: v })}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
