import type { ChannelInput, WorkspaceChannel } from "@starfield/contracts";
import {
  Badge,
  Button,
  Card,
  Chip,
  Dialog,
  DialogContent,
  Drawer,
  DrawerContent,
  Field,
  Input,
  LoadMore,
  PageHeader,
  SearchInput,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Toolbar,
  toast,
} from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { channelsPageQuery, useChannelsAction, useCreateChannel } from "@/lib/api/queries";

const kindLabel: Record<WorkspaceChannel["kind"], string> = {
  slack: "Slack",
  pagerduty: "PagerDuty",
  email: "Email",
  github: "GitHub",
  webhook: "Webhook",
  teams: "Teams",
};

export function WorkspaceChannelsPage({
  workspace,
  adding,
  onAdding,
}: {
  workspace: string;
  adding: boolean;
  onAdding: (v: boolean) => void;
}) {
  const { data } = useSuspenseQuery(channelsPageQuery(workspace));
  const act = useChannelsAction(workspace);
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(12);
  const [removing, setRemoving] = useState<WorkspaceChannel | null>(null);
  const rows = data.filter(
    (c) => !q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase()),
  );
  const shown = rows.slice(0, limit);
  return (
    <>
      <PageHeader
        title="Channels"
        meta={
          <span className="text-fg-subtle">
            Where alert rules can send · shared by all projects
          </span>
        }
        actions={
          <Button variant="primary" onClick={() => onAdding(true)}>
            <Plus className="size-3.5" aria-hidden /> Add channel
          </Button>
        }
      />
      <Card>
        <Toolbar>
          <SearchInput
            value={q}
            onValueChange={(v) => {
              setQ(v);
              setLimit(12);
            }}
            placeholder="Search channels"
            aria-label="Search channels"
            className="w-[240px]"
          />
          <span className="flex-1" />
          <span className="text-xs text-fg-subtle">
            Showing {shown.length} of {rows.length}
          </span>
        </Toolbar>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Channel</TableHead>
              <TableHead className="w-[100px]">Type</TableHead>
              <TableHead className="w-[210px]">Owner · allowed</TableHead>
              <TableHead className="w-[90px]">Used by</TableHead>
              <TableHead className="w-[90px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  <span className="flex flex-col">
                    <span className="font-medium">{c.name}</span>
                    <span className="text-xs text-fg-subtle">{c.target}</span>
                  </span>
                </TableCell>
                <TableCell>
                  <Badge>{kindLabel[c.kind]}</Badge>
                </TableCell>
                <TableCell>
                  <span className="flex flex-col">
                    <span>{c.ownerTeam}</span>
                    <span className="text-xs text-fg-subtle">{c.allowed}</span>
                  </span>
                </TableCell>
                <TableCell muted>{c.rules} rules</TableCell>
                <TableCell className="text-right">
                  <Button size="sm" onClick={() => setRemoving(c)}>
                    Remove
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <LoadMore
          shown={shown.length}
          total={rows.length}
          noun="channels"
          step={12}
          onMore={() => setLimit((n) => n + 12)}
        />
      </Card>
      <Drawer open={adding} onOpenChange={(o) => !o && onAdding(false)}>
        {adding ? <AddChannelDrawer workspace={workspace} onClose={() => onAdding(false)} /> : null}
      </Drawer>
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        {removing ? (
          <DialogContent
            title={`Remove ${removing.name}?`}
            width={420}
            footer={
              <>
                <Button onClick={() => setRemoving(null)}>Keep it</Button>
                <Button
                  variant="danger"
                  loading={act.isPending}
                  onClick={() =>
                    act.mutate(
                      { action: "remove", id: removing.id },
                      {
                        onSuccess: () => {
                          toast(`Removed ${removing.name} · ${removing.rules} rules affected`);
                          setRemoving(null);
                        },
                      },
                    )
                  }
                >
                  Remove channel
                </Button>
              </>
            }
          >
            <p className="px-5 py-4 text-sm text-fg">
              {removing.rules > 0
                ? `${removing.rules} alert rule${removing.rules === 1 ? "" : "s"} send here and will point nowhere until you pick a new channel.`
                : "No alert rules use this channel."}
            </p>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}

function AddChannelDrawer({ workspace, onClose }: { workspace: string; onClose: () => void }) {
  const create = useCreateChannel(workspace);
  const [d, setD] = useState<ChannelInput>({ kind: "slack", name: "", target: "" });
  // The one credential the kind delivers with; it is stored as a secret and never read back,
  // so the drawer is the only place it is ever visible.
  const secretField =
    d.kind === "slack"
      ? { label: "Webhook URL", placeholder: "https://hooks.slack.com/services/…" }
      : d.kind === "pagerduty"
        ? { label: "Routing key", placeholder: "Events v2 integration key" }
        : d.kind === "webhook"
          ? { label: "Bearer token", placeholder: "optional" }
          : null;
  const targetLabel =
    d.kind === "slack"
      ? ["Channel", "#ops-alerts"]
      : d.kind === "email"
        ? ["Address", "team@acme.com"]
        : d.kind === "webhook"
          ? ["URL", "https://…"]
          : ["Integration key", "https://…"];
  return (
    <DrawerContent
      title="Add channel"
      width={520}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!d.name.trim()}
            loading={create.isPending}
            onClick={() =>
              create.mutate(d, {
                onSuccess: (c) => {
                  toast.success(`Saved ${c.name}`);
                  onClose();
                },
              })
            }
          >
            Save channel
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 px-5 py-4">
        <Field label="Type">
          {() => (
            <div className="flex flex-wrap gap-1.5">
              {(["slack", "email", "pagerduty", "webhook", "teams"] as const).map((k) => (
                <Chip
                  key={k}
                  selected={d.kind === k}
                  onClick={() => setD({ ...d, kind: k, secret: "" })}
                >
                  {kindLabel[k]}
                </Chip>
              ))}
            </div>
          )}
        </Field>
        <Field label="Name" required>
          {({ id }) => (
            <Input
              id={id}
              value={d.name}
              placeholder="e.g. #ops-alerts"
              onChange={(e) => setD({ ...d, name: e.target.value })}
            />
          )}
        </Field>
        <Field label={targetLabel[0] ?? "Target"}>
          {({ id }) => (
            <Input
              id={id}
              mono
              value={d.target}
              placeholder={targetLabel[1]}
              onChange={(e) => setD({ ...d, target: e.target.value })}
            />
          )}
        </Field>
        {secretField ? (
          <Field
            label={secretField.label}
            hint="Stored as a secret · alerts cannot reach this channel without it"
          >
            {({ id }) => (
              <Input
                id={id}
                mono
                type="password"
                autoComplete="off"
                value={d.secret ?? ""}
                placeholder={secretField.placeholder}
                onChange={(e) => setD({ ...d, secret: e.target.value })}
              />
            )}
          </Field>
        ) : null}
      </div>
    </DrawerContent>
  );
}
