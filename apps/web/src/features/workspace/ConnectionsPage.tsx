import {
  Button,
  Card,
  Chip,
  ConnectionStatus,
  cn,
  Drawer,
  EmptyState,
  PageHeader,
  Picker,
  type PickerItem,
  SearchInput,
  StatTile,
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  Toolbar,
  toast,
  WarehouseMark,
} from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { isMotherDuck } from "@/features/shared/pickers";
import { ConnectionDrawer } from "@/features/workspace/ConnectionDrawer";
import { typeLabel } from "@/features/workspace/connectionFields";
import { connectionsPageQuery, meQuery, useConnectionsAction } from "@/lib/api/queries";
import { ConfirmDialog } from "./ConfirmDialog";

const PAGE_SIZE = 25;

export function WorkspaceConnectionsPage({
  workspace,
  adding,
  onAdding,
  selected,
  onSelect,
}: {
  workspace: string;
  adding: boolean;
  onAdding: (v: boolean) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { data: me } = useSuspenseQuery(meQuery());
  const role = me.workspaces.find((w) => w.slug === workspace)?.role;
  const canEdit = role === "owner" || role === "admin";
  const act = useConnectionsAction(workspace);
  const [q, setQ] = useState("");
  const [type, setType] = useState<string>("all");
  const [owner, setOwner] = useState<string>("all");
  const [expiring, setExpiring] = useState(false);
  const [page, setPage] = useState(1);
  const [confirmAll, setConfirmAll] = useState(false);

  // Debounce the search box before it hits the server, like RunsPage.
  const [needle, setNeedle] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setNeedle(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  const { data } = useSuspenseQuery(
    connectionsPageQuery(workspace, {
      q: needle,
      type,
      owner,
      expiring,
      page,
      pageSize: PAGE_SIZE,
    }),
  );
  const rows = data.items;
  const expiringCount = data.expiringCount;
  // Owner teams that actually own a connection here, with counts — a facet over the whole
  // workspace so the picker doesn't collapse as the table narrows.
  const ownerItems = useMemo<PickerItem[]>(
    () => [
      { id: "all", label: "Any owner team" },
      ...data.ownerTeams.map(({ id, count }) => ({ id, label: id, meta: `${count} connections` })),
    ],
    [data.ownerTeams],
  );
  // Only the warehouse types present in this workspace get a chip.
  const presentTypes = data.types;
  const reset = () => setPage(1);
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const to = Math.min(data.total, data.page * data.pageSize);

  return (
    <>
      <PageHeader
        title="Connections"
        meta={
          <span className="text-fg-subtle">
            Warehouse credentials shared by every project · attached per environment
          </span>
        }
        actions={
          <Button variant="primary" onClick={() => onAdding(true)}>
            <Plus className="size-3.5" aria-hidden /> Add connection
          </Button>
        }
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Keys expiring ≤ 30d"
          value={expiringCount}
          sub="rotate before jobs fail"
          tone={expiringCount ? "err" : "default"}
          onClick={() => {
            setExpiring(true);
            reset();
          }}
        />
      </div>
      <Card>
        <Toolbar>
          <SearchInput
            value={q}
            onValueChange={(v) => {
              setQ(v);
              reset();
            }}
            placeholder="Search by name, account, type or team"
            aria-label="Search connections"
            className="w-[300px]"
          />
          <div className="w-[220px]">
            <Picker
              aria-label="Owner team"
              items={ownerItems}
              value={owner}
              onValueChange={(id) => {
                setOwner(id);
                reset();
              }}
              placeholder="Owner team…"
              mono={false}
            />
          </div>
          <Chip
            selected={expiring}
            onClick={() => {
              setExpiring(!expiring);
              reset();
            }}
          >
            Expiring ≤ 30d
          </Chip>
          <Button size="sm" disabled={!canEdit || !rows.length} onClick={() => setConfirmAll(true)}>
            Test all shown
          </Button>
          <span className="flex flex-wrap gap-1">
            <Chip
              selected={type === "all"}
              onClick={() => {
                setType("all");
                reset();
              }}
            >
              All types
            </Chip>
            {presentTypes.map((t) => (
              <Chip
                key={t}
                selected={type === t}
                onClick={() => {
                  setType(t);
                  reset();
                }}
              >
                {t}
              </Chip>
            ))}
          </span>
          <span className="flex-1" />
        </Toolbar>
        {data.total === 0 && !needle && type === "all" && owner === "all" && !expiring ? (
          <EmptyState
            title="No connections yet"
            description="A connection holds the credentials dbt uses to build in your warehouse. They go straight to the secret store, and only runner tasks receive them."
            action={
              <Button variant="primary" disabled={!canEdit} onClick={() => onAdding(true)}>
                Add connection
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState title="No connection matches." />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[44px]" />
                  <TableHead>Connection</TableHead>
                  <TableHead>Account</TableHead>
                  <TableHead className="w-[170px]">Auth</TableHead>
                  <TableHead className="w-[170px]">Owner team</TableHead>
                  <TableHead className="w-[170px]">Used by</TableHead>
                  <TableHead className="w-[300px]">Health</TableHead>
                  <TableHead className="w-[40px]" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((c) => (
                  <TableRow key={c.id} clickable onClick={() => onSelect(c.id)}>
                    <TableCell>
                      <WarehouseMark warehouse={c.type} motherduck={isMotherDuck(c)} />
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col">
                        <span className="font-mono text-sm font-medium">{c.name}</span>
                        <span className="text-xs text-fg-subtle">
                          {typeLabel[c.type]}
                          {c.role ? ` · role ${c.role}` : ""}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell mono muted>
                      {c.account}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col">
                        <span>{c.auth}</span>
                        <span
                          className={cn("text-xs", c.keyWarning ? "text-err-fg" : "text-fg-subtle")}
                        >
                          {c.keyExpiry ? `Key expires ${c.keyExpiry}` : "no expiry"}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="truncate">{c.ownerTeam}</TableCell>
                    <TableCell muted>{c.usedBy}</TableCell>
                    {/* Bounded so a failed test's message truncates (full text on hover, whole
                        message in the drawer) instead of stretching the table off the page. */}
                    <TableCell>
                      <ConnectionStatus
                        className="flex max-w-[300px]"
                        status={
                          c.health === "testing"
                            ? "testing"
                            : c.health === "degraded"
                              ? "failed"
                              : c.health === "untested"
                                ? "untested"
                                : "connected"
                        }
                        detail={
                          c.lastTest && c.lastTest.status !== "queued"
                            ? `${c.lastTest.at}${c.lastTest.message ? ` · ${c.lastTest.message}` : ""}`
                            : undefined
                        }
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <ChevronRight className="size-3.5 text-fg-subtle" aria-hidden />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <TableFooter
              shown={to - from + 1}
              total={data.total}
              noun="connections"
              pager={
                <>
                  <Button
                    size="sm"
                    disabled={data.page <= 1}
                    onClick={() => setPage(data.page - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    size="sm"
                    disabled={data.page >= pages}
                    onClick={() => setPage(data.page + 1)}
                  >
                    Next
                  </Button>
                </>
              }
            />
          </>
        )}
        <p className="border-t border-border-subtle px-4 py-2 text-xs text-fg-subtle">
          Projects never see credentials. An environment selects a connection by name; replacing
          credentials here applies to every environment that uses it on its next run.
        </p>
      </Card>
      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        title={`Test ${rows.length} connection${rows.length === 1 ? "" : "s"}?`}
        description={`Each one queues a dbt debug on a runner. Only the ${rows.length} rows shown are tested.`}
        confirmLabel="Test them"
        onConfirm={() => {
          act.mutate(
            { action: "test_all", ids: rows.map((c) => c.id) },
            { onSuccess: () => toast.success(`Testing ${rows.length} connections…`) },
          );
          setConfirmAll(false);
        }}
      />
      <Drawer
        open={selected !== null || adding}
        onOpenChange={(o) => {
          if (!o) {
            onSelect(null);
            onAdding(false);
          }
        }}
      >
        {(selected || adding) && (
          <ConnectionDrawer
            workspace={workspace}
            id={adding ? null : selected}
            canEdit={canEdit}
            onClose={() => {
              onSelect(null);
              onAdding(false);
            }}
            onCreated={(id) => {
              onAdding(false);
              onSelect(id);
            }}
          />
        )}
      </Drawer>
    </>
  );
}
