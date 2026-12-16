import type { ConnectionSummary, ConnectionType } from "@starfield/contracts";
import { Picker, type PickerItem, warehousePickerIcon } from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { connectionsQuery, membersQuery, teamsQuery } from "@/lib/api/queries";

/** A DuckDB connection whose account reads `md:…` is MotherDuck. */
export const isMotherDuck = (c: { type: ConnectionType; account: string }) =>
  c.type === "DuckDB" && c.account.startsWith("md:");

export function connectionItems(list: ConnectionSummary[]): PickerItem[] {
  return list.map((c) => ({
    id: c.id,
    label: c.name,
    meta: `${c.account} · ${c.usedBy}`,
    group: c.type,
    ...warehousePickerIcon(c.type, { motherduck: isMotherDuck(c) }),
  }));
}

/** Single-select over every workspace connection, grouped by warehouse type. */
export function ConnectionPicker({
  workspace,
  value,
  onChange,
  footer = true,
}: {
  workspace: string;
  value: string | null;
  onChange: (id: string) => void;
  footer?: boolean;
}) {
  const { data = [] } = useQuery(connectionsQuery(workspace));
  const items = useMemo(() => connectionItems(data), [data]);
  const navigate = useNavigate();
  return (
    <Picker
      aria-label="Connection"
      items={items}
      value={value}
      onValueChange={(id) => id && onChange(id)}
      placeholder="Pick a connection…"
      searchPlaceholder={`Search ${data.length} connections…`}
      footer={
        footer
          ? {
              label: "Browse or add connections in the workspace",
              onSelect: () =>
                navigate({
                  to: "/w/$workspace/$section",
                  params: { workspace, section: "connections" },
                }),
            }
          : undefined
      }
    />
  );
}

/** Single-select over the workspace's teams (Okta groups), grouped by function. */
export function TeamPicker({
  workspace,
  value,
  onChange,
}: {
  workspace: string;
  value: string | null;
  onChange: (id: string) => void;
}) {
  const { data = [] } = useQuery(teamsQuery(workspace));
  const items = useMemo<PickerItem[]>(
    () => data.map((t) => ({ id: t.id, label: t.name, meta: t.meta, group: t.group })),
    [data],
  );
  return (
    <Picker
      aria-label="Owner team"
      items={items}
      value={value}
      onValueChange={(id) => id && onChange(id)}
      placeholder="Pick a team…"
      searchPlaceholder={`Search ${data.length} teams…`}
      mono={false}
    />
  );
}

/** Workspace people not yet on the project (service accounts excluded). */
export function MemberPicker({
  workspace,
  exclude,
  value,
  onChange,
}: {
  workspace: string;
  exclude: string[];
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const { data = [] } = useQuery(membersQuery(workspace));
  const navigate = useNavigate();
  const items = useMemo<PickerItem[]>(
    () =>
      data
        .filter((m) => m.role !== "service" && !m.deprovisioned && !exclude.includes(m.id))
        .map((m) => ({
          id: m.id,
          label: m.name,
          meta: `${m.email} · workspace ${m.role[0]?.toUpperCase()}${m.role.slice(1)}`,
          group: m.role === "owner" || m.role === "admin" ? "Admins (inherit access)" : "Members",
        })),
    [data, exclude],
  );
  return (
    <Picker
      aria-label="Workspace member"
      items={items}
      value={value}
      onValueChange={(id) => onChange(id)}
      placeholder="Add a workspace member…"
      searchPlaceholder={`Search ${items.length} people…`}
      mono={false}
      footer={{
        label: "Invite someone new at the workspace",
        onSelect: () =>
          navigate({ to: "/w/$workspace/$section", params: { workspace, section: "members" } }),
      }}
    />
  );
}
