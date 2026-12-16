import type {
  ConnectionDetail,
  ConnectionDetails,
  ConnectionSecrets,
  ConnectionTest,
  ConnectionType,
} from "@starfield/contracts";
import {
  Button,
  Chip,
  ConnectionStatus,
  cn,
  DrawerContent,
  Field,
  Input,
  Picker,
  type PickerItem,
  SectionTitle,
  SegmentedControl,
  Spinner,
  SwitchRow,
  Textarea,
  toast,
  warehouseStyle,
} from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { isMotherDuck } from "@/features/shared/pickers";
import { track } from "@/lib/analytics";
import {
  connectionQuery,
  connectionTestQuery,
  teamsQuery,
  useCreateConnection,
  useQueueConnectionTest,
  useTestConnection,
  useUpdateConnection,
  workspaceQuery,
} from "@/lib/api/queries";
import {
  detailFields,
  emptyDetails,
  type FieldSpec,
  missingDetails,
  secretFields,
  typeLabel,
} from "./connectionFields";

const types: ConnectionType[] = [
  "Snowflake",
  "BigQuery",
  "Databricks",
  "Redshift",
  "Postgres",
  "DuckDB",
];

/** Edit an existing connection (loads it) or create a new one (`id` null). */
export function ConnectionDrawer({
  workspace,
  id,
  canEdit,
  onClose,
  onCreated,
}: {
  workspace: string;
  id: string | null;
  canEdit: boolean;
  onClose: () => void;
  onCreated?: (id: string) => void;
}) {
  if (id)
    return <EditConnection workspace={workspace} id={id} canEdit={canEdit} onClose={onClose} />;
  return <CreateConnection workspace={workspace} onClose={onClose} onCreated={onCreated} />;
}

function CreateConnection({
  workspace,
  onClose,
  onCreated,
}: {
  workspace: string;
  onClose: () => void;
  onCreated?: (id: string) => void;
}) {
  const create = useCreateConnection(workspace);
  const [name, setName] = useState("");
  const queueTest = useQueueConnectionTest(workspace);
  const [details, setDetails] = useState<ConnectionDetails>(emptyDetails("Snowflake"));
  const [secrets, setSecrets] = useState<ConnectionSecrets>({});
  const [ownerTeam, setOwnerTeam] = useState("");
  const [allowed, setAllowed] = useState<string[] | null>(null);
  const [touched, setTouched] = useState(false);
  const missing = missingDetails(details);
  const nameErr = touched && !name.trim() ? "Name is required." : undefined;
  const submit = () => {
    setTouched(true);
    if (!name.trim() || missing.length) return;
    create.mutate(
      { name: name.trim(), details, secrets, ownerTeam, allowedProjects: allowed },
      {
        onSuccess: (c) => {
          // Land in the drawer with a test already queued, so the outcome is the next thing seen.
          if (c.credentials.configured) queueTest.mutate(c.id);
          toast.success(`Connection ${c.name} created`);
          onCreated?.(c.id);
        },
        onError: (e) => toast.error(e.message),
      },
    );
  };
  return (
    <DrawerContent
      title="Add connection"
      subtitle="Credentials go to the secret store and are handed to runners only."
      width={560}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={create.isPending} onClick={submit}>
            Create and test
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Name" error={nameErr} required>
          {({ id }) => (
            <Input
              id={id}
              mono
              value={name}
              placeholder={details.type === "DuckDB" ? "motherduck" : "snowflake-prod"}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => setTouched(true)}
            />
          )}
        </Field>
        <Field label="Warehouse">
          {() => (
            <div className="flex flex-wrap gap-1.5">
              {types.map((t) => (
                <Chip
                  key={t}
                  selected={details.type === t}
                  onClick={() => {
                    setDetails(emptyDetails(t));
                    setSecrets({});
                  }}
                >
                  {typeLabel[t]}
                </Chip>
              ))}
            </div>
          )}
        </Field>
        <DetailsForm details={details} onChange={setDetails} showMissing={touched} />
        <SectionTitle>Credentials</SectionTitle>
        <SecretsForm type={details.type} details={details} value={secrets} onChange={setSecrets} />
        <SectionTitle>Access</SectionTitle>
        <AccessForm
          workspace={workspace}
          ownerTeam={ownerTeam}
          onOwnerTeam={setOwnerTeam}
          allowed={allowed}
          onAllowed={setAllowed}
        />
      </div>
    </DrawerContent>
  );
}

function EditConnection({
  workspace,
  id,
  canEdit,
  onClose,
}: {
  workspace: string;
  id: string;
  canEdit: boolean;
  onClose: () => void;
}) {
  // Non-suspending query: the drawer shell mounts once and only its body swaps in, so Radix
  // does not close and reopen the dialog when the data arrives.
  const { data: c, error } = useQuery(connectionQuery(workspace, id));
  const update = useUpdateConnection(workspace, id);
  const [name, setName] = useState("");
  const [details, setDetails] = useState<ConnectionDetails | null>(null);
  const [secrets, setSecrets] = useState<ConnectionSecrets>({});
  const [ownerTeam, setOwnerTeam] = useState("");
  const [allowed, setAllowed] = useState<string[] | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  // Seed the form once per connection (not on every refetch, which would clobber edits).
  useEffect(() => {
    if (!c || loadedFor === c.id) return;
    setName(c.name);
    setDetails(c.details);
    setOwnerTeam(c.ownerTeam);
    setAllowed(c.allowedProjects);
    setSecrets({});
    setLoadedFor(c.id);
  }, [c, loadedFor]);
  const ready = c && details && loadedFor === c.id;
  const secretsDirty = Object.values(secrets).some((v) => v?.trim());
  const detailsDirty = ready ? JSON.stringify(details) !== JSON.stringify(c.details) : false;
  const allowedDirty = ready
    ? JSON.stringify(allowed) !== JSON.stringify(c.allowedProjects)
    : false;
  const dirty =
    ready &&
    (name !== c.name || detailsDirty || ownerTeam !== c.ownerTeam || allowedDirty || secretsDirty);
  const save = () => {
    if (!ready || !details) return;
    const missing = missingDetails(details);
    if (missing.length) {
      toast.error(`Fill in ${missing.join(", ")}`);
      return;
    }
    update.mutate(
      {
        name: name !== c.name ? name : undefined,
        details: detailsDirty ? details : undefined,
        ownerTeam: ownerTeam !== c.ownerTeam ? ownerTeam : undefined,
        allowedProjects: allowedDirty ? allowed : undefined,
        secrets: secretsDirty ? secrets : undefined,
      },
      {
        onSuccess: () => {
          setSecrets({});
          toast.success(secretsDirty ? "Saved · credentials updated" : "Connection saved");
        },
        onError: (e) => toast.error(e.message),
      },
    );
  };
  return (
    <DrawerContent
      title={c?.name ?? id}
      subtitle={
        c
          ? `${warehouseStyle(c.type, { motherduck: isMotherDuck(c) }).label} · owner ${c.ownerTeam || "unassigned"}`
          : " "
      }
      width={560}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          {canEdit && (
            <Button
              variant="primary"
              disabled={!dirty || update.isPending}
              loading={update.isPending}
              onClick={save}
            >
              Save changes
            </Button>
          )}
        </>
      }
    >
      {error ? (
        <p className="text-sm text-err-fg">{error.message}</p>
      ) : !ready || !c || !details ? (
        <div className="flex min-h-40 items-center justify-center text-fg-subtle">
          <Spinner size={16} />
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <SectionTitle>Warehouse</SectionTitle>
          <Field label="Name">
            {({ id: fid }) => (
              <Input
                id={fid}
                mono
                value={name}
                disabled={!canEdit}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <DetailsForm details={details} onChange={setDetails} disabled={!canEdit} />

          <SectionTitle>Credentials</SectionTitle>
          <CredentialsStatus workspace={workspace} connection={c} canEdit={canEdit} />
          {canEdit && (
            <SecretsForm
              type={c.type}
              details={details}
              value={secrets}
              onChange={setSecrets}
              replace
            />
          )}

          <SectionTitle>Access</SectionTitle>
          <AccessForm
            workspace={workspace}
            ownerTeam={ownerTeam}
            onOwnerTeam={setOwnerTeam}
            allowed={allowed}
            onAllowed={setAllowed}
            disabled={!canEdit}
          />
          <div>
            <p className="mb-1 text-xs font-medium text-fg-muted">Used by</p>
            {c.environments.length === 0 ? (
              <p className="text-sm text-fg-subtle">No environment uses this connection yet.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {c.environments.map((e) => (
                  <li key={`${e.projectSlug}/${e.environmentSlug}`}>
                    <Link
                      to="/w/$workspace/p/$project/environments"
                      params={{ workspace, project: e.projectSlug }}
                      className="text-accent-fg hover:underline"
                    >
                      {e.project}
                    </Link>
                    <span className="text-fg-subtle"> · {e.environment}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </DrawerContent>
  );
}

/** Status line + Test button; polls while a test is running on a runner. */
function CredentialsStatus({
  workspace,
  connection: c,
  canEdit,
}: {
  workspace: string;
  connection: ConnectionDetail;
  canEdit: boolean;
}) {
  const test = useTestConnection(workspace, c.id);
  const { data: latest } = useQuery({
    ...connectionTestQuery(workspace, c.id),
    initialData: c.lastTest,
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === "queued" || s === "running" ? 1_500 : false;
    },
  });
  const t: ConnectionTest | null = latest ?? null;
  const running = t?.status === "queued" || t?.status === "running";
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-subtle px-3 py-2 text-sm">
      <div className="flex items-center gap-3">
        {/* One vocabulary for health, the same component the list row uses. */}
        <ConnectionStatus
          className="min-w-0 flex-1"
          wrap
          status={
            running
              ? "testing"
              : t?.status === "fail"
                ? "failed"
                : t?.status === "ok"
                  ? "connected"
                  : "untested"
          }
          detail={
            running ? "running dbt debug on a runner" : t ? `${t.at} · ${t.message}` : undefined
          }
        />
        {canEdit && (
          <Button
            size="sm"
            loading={running || test.isPending}
            disabled={!c.credentials.configured}
            onClick={() => {
              track("connection_test_requested", { workspace, connection: c.id });
              test.mutate(undefined, { onError: (e) => toast.error(e.message) });
            }}
          >
            Test connection
          </Button>
        )}
      </div>
      <p className="text-xs text-fg-subtle">
        {c.credentials.setAt
          ? `Credentials set ${c.credentials.setAt}${c.credentials.setBy ? ` by ${c.credentials.setBy}` : ""}`
          : "No credentials stored — add them below, then test."}
      </p>
    </div>
  );
}

function DetailsForm({
  details,
  onChange,
  disabled,
  showMissing,
}: {
  details: ConnectionDetails;
  onChange: (d: ConnectionDetails) => void;
  disabled?: boolean;
  showMissing?: boolean;
}) {
  const specs = detailFields[details.type];
  const missing = showMissing ? new Set(missingDetails(details)) : new Set<string>();
  const set = (key: string, value: unknown) =>
    onChange({ ...details, [key]: value } as ConnectionDetails);
  const record = details as unknown as Record<string, unknown>;
  return (
    <div className="grid grid-cols-2 gap-3">
      {specs.map((f) => (
        <FieldInput
          key={f.key}
          spec={f}
          value={record[f.key]}
          onChange={(v) => set(f.key, v)}
          disabled={disabled}
          error={missing.has(f.key) ? "Required" : undefined}
          wide={
            f.kind === "toggle" || f.key === "host" || f.key === "account" || f.key === "httpPath"
          }
        />
      ))}
    </div>
  );
}

function SecretsForm({
  type,
  details,
  value,
  onChange,
  replace,
}: {
  type: ConnectionType;
  details: ConnectionDetails;
  value: ConnectionSecrets;
  onChange: (s: ConnectionSecrets) => void;
  replace?: boolean;
}) {
  const record = details as unknown as Record<string, unknown>;
  const specs = secretFields[type].filter(
    (f) => !f.when || String(record[f.when.key] ?? "") === f.when.equals,
  );
  return (
    <div className="flex flex-col gap-3">
      {replace && (
        <p className="text-xs text-fg-subtle">
          Enter new values to replace the stored credentials; empty fields keep what is stored.
        </p>
      )}
      {specs.map((f) => (
        <FieldInput
          key={f.key}
          spec={f}
          value={value[f.key] ?? ""}
          onChange={(v) => onChange({ ...value, [f.key]: String(v) })}
          wide
        />
      ))}
    </div>
  );
}

function AccessForm({
  workspace,
  ownerTeam,
  onOwnerTeam,
  allowed,
  onAllowed,
  disabled,
}: {
  workspace: string;
  ownerTeam: string;
  onOwnerTeam: (t: string) => void;
  allowed: string[] | null;
  onAllowed: (p: string[] | null) => void;
  disabled?: boolean;
}) {
  const { data: teams = [] } = useQuery(teamsQuery(workspace));
  // The shell already holds this 894 B overview; the 15 KB projects page is never fetched here.
  const { data: overview } = useQuery(workspaceQuery(workspace));
  const teamItems = useMemo<PickerItem[]>(
    () => teams.map((t) => ({ id: t.id, label: t.name, meta: t.meta, group: t.group })),
    [teams],
  );
  const projectItems = useMemo<PickerItem[]>(
    () => (overview?.projects ?? []).map((p) => ({ id: p.slug, label: p.name })),
    [overview],
  );
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Owner team" hint="Who to ask about this warehouse.">
        {() => (
          <Picker
            items={teamItems}
            value={ownerTeam || null}
            placeholder="Choose a team"
            disabled={disabled}
            onValueChange={(id) => onOwnerTeam(id)}
          />
        )}
      </Field>
      <Field label="Projects allowed to use it">
        {() => (
          <div className="flex flex-col gap-2">
            <SegmentedControl
              aria-label="Projects allowed to use this connection"
              value={allowed === null ? "all" : "some"}
              onValueChange={(v) => {
                if (!disabled) onAllowed(v === "all" ? null : (allowed ?? []));
              }}
              options={[
                { value: "all", label: "All projects" },
                { value: "some", label: "Selected" },
              ]}
            />
            {allowed !== null && (
              <Picker
                multiple
                items={projectItems}
                value={allowed}
                placeholder="Pick projects"
                disabled={disabled}
                onValueChange={(ids) => onAllowed(ids)}
              />
            )}
          </div>
        )}
      </Field>
    </div>
  );
}

function FieldInput({
  spec,
  value,
  onChange,
  disabled,
  error,
  wide,
}: {
  spec: FieldSpec;
  value: unknown;
  onChange: (v: unknown) => void;
  disabled?: boolean;
  error?: string;
  wide?: boolean;
}) {
  // Password fields reveal nothing after save; the reveal resets when the value is cleared.
  const [reveal, setReveal] = useState(false);
  useEffect(() => {
    if (value === "") setReveal(false);
  }, [value]);
  const cls = wide ? "col-span-2" : undefined;
  if (spec.kind === "toggle")
    return (
      <div className={cn(cls, "pt-1")}>
        <SwitchRow
          label={spec.label}
          description={spec.help}
          checked={Boolean(value)}
          disabled={disabled}
          onCheckedChange={(v) => onChange(v)}
        />
      </div>
    );
  return (
    <Field label={spec.label} hint={spec.help} error={error} className={cls}>
      {({ id }) =>
        spec.kind === "select" ? (
          <SegmentedControl
            aria-label={spec.label}
            value={String(value ?? "")}
            onValueChange={(v) => {
              if (!disabled) onChange(v);
            }}
            options={spec.options ?? []}
          />
        ) : spec.kind === "multiline" ? (
          <Textarea
            id={id}
            mono
            rows={4}
            value={String(value ?? "")}
            placeholder={spec.placeholder}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        ) : (
          <div className="flex gap-1.5">
            <Input
              id={id}
              mono={spec.mono || spec.kind === "password"}
              type={
                spec.kind === "password" && !reveal
                  ? "password"
                  : spec.kind === "number"
                    ? "number"
                    : "text"
              }
              value={String(value ?? "")}
              placeholder={spec.placeholder}
              disabled={disabled}
              autoComplete="off"
              onChange={(e) =>
                onChange(spec.kind === "number" ? Number(e.target.value) || 0 : e.target.value)
              }
            />
            {spec.kind === "password" && (
              <Button size="sm" onClick={() => setReveal((r) => !r)}>
                {reveal ? "Hide" : "Show"}
              </Button>
            )}
          </div>
        )
      }
    </Field>
  );
}
