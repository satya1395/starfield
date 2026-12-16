import { DBT_LINE_ORDER } from "@starfield/contracts";
import {
  Button,
  Card,
  Chip,
  DescriptionList,
  Dialog,
  DialogContent,
  Field,
  Input,
  PageHeader,
  SwitchRow,
  toast,
} from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useWorkspaceSettingsAction, workspaceSettingsQuery } from "@/lib/api/queries";
import { dbtLineHint, dbtLineLabel } from "@/lib/dbt";

export function WorkspaceSettingsPage({ workspace }: { workspace: string }) {
  const { data } = useSuspenseQuery(workspaceSettingsQuery(workspace));
  const act = useWorkspaceSettingsAction(workspace);
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [allowlist, setAllowlist] = useState(data.security.allowlist);

  // Single save model: every control writes on change and shows a "Saved" pulse via toast —
  // no separate Save button anywhere on this screen.
  const saveGeneral = (patch: Partial<typeof data.general>) =>
    act.mutate(
      { action: "save_general", general: { ...data.general, ...patch } },
      { onSuccess: () => toast.success("Saved") },
    );
  const sec = (key: string, value: boolean | string) =>
    act.mutate({ action: "set_security", key, value }, { onSuccess: () => toast.success("Saved") });
  const sso = (key: string, value: boolean) =>
    act.mutate({ action: "set_sso", key, value }, { onSuccess: () => toast.success("Saved") });

  return (
    <>
      <PageHeader
        title="Settings"
        meta={<span className="font-mono text-fg-subtle">{data.general.slug}</span>}
      />
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="flex flex-col gap-4">
          <Card title="General">
            <div className="flex flex-col gap-4 px-4 py-4">
              <Field label="Name">
                {({ id }) => (
                  <Input
                    id={id}
                    defaultValue={data.general.name}
                    onBlur={(e) =>
                      e.target.value !== data.general.name && saveGeneral({ name: e.target.value })
                    }
                    className="w-[320px]"
                  />
                )}
              </Field>
              <Field label="Slug" hint="Changing it moves the workspace URL.">
                {({ id }) => (
                  <span className="flex items-center gap-1">
                    <span className="font-mono text-sm text-fg-subtle">app.acme-dbt.io/</span>
                    <Input
                      id={id}
                      mono
                      defaultValue={data.general.slug}
                      onBlur={(e) =>
                        e.target.value !== data.general.slug &&
                        saveGeneral({ slug: e.target.value })
                      }
                      className="w-[200px]"
                    />
                  </span>
                )}
              </Field>
              <Field label="Data region">
                {() => (
                  <div className="flex gap-1.5">
                    {["us-east-1", "eu-west-1", "ap-southeast-2"].map((r) => (
                      <Chip
                        key={r}
                        mono
                        selected={data.general.region === r}
                        onClick={() => saveGeneral({ region: r })}
                      >
                        {r}
                      </Chip>
                    ))}
                  </div>
                )}
              </Field>
              <Field label="Default dbt version" hint={dbtLineHint(data.general.dbtVersion)}>
                {() => (
                  <div className="flex flex-wrap gap-1.5">
                    {DBT_LINE_ORDER.map((v) => (
                      <Chip
                        key={v}
                        mono
                        selected={data.general.dbtVersion === v}
                        onClick={() => saveGeneral({ dbtVersion: v })}
                      >
                        {dbtLineLabel(v)}
                      </Chip>
                    ))}
                  </div>
                )}
              </Field>
            </div>
          </Card>
          <Card
            title={<span className="text-err-fg">Danger zone</span>}
            className="border-err-border"
          >
            <div className="flex flex-col gap-3 px-4 py-4">
              <div className="flex items-center gap-4">
                <span className="flex flex-1 flex-col">
                  <span className="font-medium">Delete workspace</span>
                  <span className="text-sm text-fg-muted">
                    Deletes all {data.projectsCount} projects, run history and connections.
                    Warehouses and repositories are untouched.
                  </span>
                </span>
                {!confirm ? (
                  <Button variant="danger" onClick={() => setConfirm(true)}>
                    Delete workspace…
                  </Button>
                ) : null}
              </div>
              {confirm ? (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-err-border bg-err-subtle px-3 py-2 text-sm">
                  <span>
                    Type <span className="font-mono">{data.general.slug}</span>
                  </span>
                  <Input
                    mono
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    className="w-[200px]"
                    aria-label="Confirm workspace slug"
                  />
                  <Button
                    variant="danger"
                    disabled={typed !== data.general.slug}
                    onClick={() => toast("This is a prototype: the workspace was not deleted")}
                  >
                    Delete permanently
                  </Button>
                  <Button onClick={() => setConfirm(false)}>Cancel</Button>
                </div>
              ) : null}
            </div>
          </Card>
        </div>
        <div className="flex flex-col gap-4">
          <Card title="Single sign-on">
            <DescriptionList
              className="px-4 py-3"
              columns={2}
              items={[
                { label: "Provider", value: data.sso.provider },
                { label: "Domains", value: data.sso.domains },
              ]}
            />
            <div className="border-t border-border-subtle">
              <SwitchRow
                label="Require SSO for all members"
                description="Password logins disabled except break-glass owner"
                checked={data.sso.requireSso}
                onCheckedChange={(v) => sso("requireSso", v)}
              />
              <SwitchRow
                label="SCIM provisioning"
                description="Groups and deprovisioning synced from Okta"
                checked={data.sso.scim}
                onCheckedChange={(v) => sso("scim", v)}
              />
              <SwitchRow
                label="Just-in-time membership"
                description="Any acme.com login joins as Member"
                checked={data.sso.jit}
                onCheckedChange={(v) => sso("jit", v)}
              />
            </div>
          </Card>
          <Card title="Security policies">
            <div className="flex flex-col gap-4 px-4 py-4">
              <Field label="Session timeout">
                {() => (
                  <div className="flex gap-1.5">
                    {["8h", "24h", "7d", "30d"].map((v) => (
                      <Chip
                        key={v}
                        mono
                        selected={data.security.session === v}
                        onClick={() => sec("session", v)}
                      >
                        {v}
                      </Chip>
                    ))}
                  </div>
                )}
              </Field>
              <Field label="IP allowlist">
                {({ id }) => (
                  <Input
                    id={id}
                    mono
                    value={allowlist}
                    placeholder="10.0.0.0/8, 203.0.113.0/24"
                    onChange={(e) => setAllowlist(e.target.value)}
                    onBlur={() =>
                      allowlist !== data.security.allowlist && sec("allowlist", allowlist)
                    }
                  />
                )}
              </Field>
            </div>
          </Card>
          <Card
            title="Workspace API tokens"
            meta={<span className="text-xs">can target any project</span>}
            actions={
              <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
                Create token
              </Button>
            }
          >
            {fresh ? (
              <div className="flex flex-wrap items-center gap-3 border-b border-border-subtle bg-accent-subtle px-4 py-2 text-sm">
                <span>Shown once:</span>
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
              </div>
            ) : null}
            <ul className="divide-y divide-border-subtle">
              {data.tokens.map((t) => (
                <li
                  key={t.id}
                  className="grid grid-cols-[1.2fr_140px_110px_80px] items-center gap-3 px-4 py-2 text-sm"
                >
                  <span className="flex flex-col">
                    <span className="font-medium">{t.name}</span>
                    <span className="font-mono text-xs text-fg-subtle">{t.prefix}</span>
                  </span>
                  <span className="font-mono text-xs">{t.scope}</span>
                  <span className="text-fg-muted">{t.lastUsed}</span>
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
            <Dialog open={creating} onOpenChange={setCreating}>
              <DialogContent
                title="Create workspace token"
                width={420}
                footer={
                  <>
                    <Button onClick={() => setCreating(false)}>Cancel</Button>
                    <Button
                      variant="primary"
                      disabled={!tokenName.trim()}
                      loading={act.isPending}
                      onClick={() =>
                        act.mutate(
                          {
                            action: "create_token",
                            tokenName,
                            tokenScope: "projects:read",
                            tokenExpiryDays: 365,
                          },
                          {
                            onSuccess: (r) => {
                              setFresh(r.token ?? null);
                              setCreating(false);
                              setTokenName("");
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
                <div className="px-5 py-4">
                  <Field label="Name" required>
                    {({ id }) => (
                      <Input
                        id={id}
                        value={tokenName}
                        placeholder="e.g. Terraform provider"
                        onChange={(e) => setTokenName(e.target.value)}
                      />
                    )}
                  </Field>
                </div>
              </DialogContent>
            </Dialog>
          </Card>
        </div>
      </div>
    </>
  );
}
