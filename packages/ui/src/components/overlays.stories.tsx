import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "./button";
import { CommandPalette } from "./command-palette";
import { Dialog, DialogContent, DialogTrigger } from "./dialog";
import { Drawer, DrawerContent, DrawerTrigger } from "./drawer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { Field } from "./field";
import { Input } from "./input";
import { Picker, type PickerItem } from "./picker";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";
import { Toaster, toast } from "./toast";

const meta = { title: "Primitives/Overlays" } satisfies Meta;
export default meta;
type Story = StoryObj;

export const Modal: Story = {
  render: () => (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm">Preview rows</Button>
      </DialogTrigger>
      <DialogContent
        title="Failing rows · not_null_orders_customer_id"
        subtitle="select * from analytics.orders where customer_id is null"
        actions={<Button size="sm">Open in warehouse</Button>}
        footer={<Button variant="primary">Done</Button>}
      >
        <div className="px-4 py-3 font-mono text-sm text-fg-muted">
          ord_88213 · null · 2026-09-03 · placed · 129.00
        </div>
      </DialogContent>
    </Dialog>
  ),
};

export const SideDrawer: Story = {
  render: () => (
    <Drawer>
      <DrawerTrigger asChild>
        <Button>Edit job</Button>
      </DrawerTrigger>
      <DrawerContent
        title="Edit daily_build"
        subtitle="acme-analytics · Production"
        toolbar={
          <Tabs defaultValue="general">
            <TabsList className="px-5">
              <TabsTrigger value="general">General</TabsTrigger>
              <TabsTrigger value="commands" count={2}>
                Commands
              </TabsTrigger>
              <TabsTrigger value="notify">Notifications</TabsTrigger>
            </TabsList>
          </Tabs>
        }
        footer={
          <>
            <span className="flex-1 text-sm text-fg-subtle">Unsaved changes</span>
            <Button>Cancel</Button>
            <Button variant="primary">Save changes</Button>
          </>
        }
      >
        <Field label="Name">{({ id }) => <Input id={id} mono defaultValue="daily_build" />}</Field>
      </DrawerContent>
    </Drawer>
  ),
};

export const UnderlineTabs: Story = {
  render: () => (
    <Tabs defaultValue="logs" className="w-[520px] rounded-md border border-border bg-surface">
      <TabsList>
        <TabsTrigger value="logs">Logs</TabsTrigger>
        <TabsTrigger value="models" count={142}>
          Models
        </TabsTrigger>
        <TabsTrigger value="tests" count={2} countTone="err">
          Tests
        </TabsTrigger>
        <TabsTrigger value="artifacts" count={4}>
          Artifacts
        </TabsTrigger>
      </TabsList>
      <TabsContent value="logs" className="p-4 text-fg-muted">
        Log viewer goes here.
      </TabsContent>
      <TabsContent value="models" className="p-4 text-fg-muted">
        142 models.
      </TabsContent>
      <TabsContent value="tests" className="p-4 text-fg-muted">
        2 failed.
      </TabsContent>
      <TabsContent value="artifacts" className="p-4 text-fg-muted">
        manifest.json, run_results.json…
      </TabsContent>
    </Tabs>
  ),
};

export const Menu: Story = {
  render: () => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>Run now ▾</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel>daily_build</DropdownMenuLabel>
        <DropdownMenuItem>Run now</DropdownMenuItem>
        <DropdownMenuItem description="Change selectors or steps for one run">
          Run with overrides…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem danger>Cancel running</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ),
};

const connections: PickerItem[] = Array.from({ length: 42 }, (_, i) => {
  const types = [
    ["Snowflake", "SF", "#29b5e8"],
    ["BigQuery", "BQ", "#4285f4"],
    ["Databricks", "DB", "#ff3621"],
    ["Redshift", "RS", "#8c4fff"],
    ["Postgres", "PG", "#336791"],
  ] as const;
  const t = types[i % 5] ?? types[0];
  const team = ["finance", "marketing", "product", "growth", "risk", "ops", "people"][
    Math.floor(i / 3) % 7
  ];
  const env = ["prod", "dev", "staging"][i % 3];
  return {
    id: `${t[0].toLowerCase()}-${team}-${env}-${i}`,
    label: `${t[0].toLowerCase()}-${team}-${env}`,
    meta: `acme-${team}-${env}.us-east-1 · ${team?.toUpperCase()}_${env?.toUpperCase()}`,
    group: t[0],
    icon: t[1],
    iconBg: t[2],
    iconFg: "#fff",
  };
}).sort((a, b) => (a.group ?? "").localeCompare(b.group ?? ""));

function PickerDemo() {
  const [v, setV] = useState<string | null>(connections[0]?.id ?? null);
  const [many, setMany] = useState<string[]>([]);
  return (
    <div className="flex w-[380px] flex-col gap-6">
      <Field label="Connection" hint="From 42 workspace connections.">
        {({ id }) => (
          <Picker
            aria-label="Connection"
            items={connections}
            value={v}
            onValueChange={setV}
            searchPlaceholder="Search 42 connections…"
            footer={{
              label: "Browse or add connections in the workspace",
              onSelect: () => toast("Opens workspace → Connections"),
            }}
            className={id ? undefined : undefined}
          />
        )}
      </Field>
      <Field label="Channels (multi)">
        {() => (
          <Picker
            multiple
            items={connections.slice(0, 12)}
            value={many}
            onValueChange={setMany}
            placeholder="Add channels…"
            mono={false}
          />
        )}
      </Field>
    </div>
  );
}
export const SearchablePicker: Story = { render: () => <PickerDemo /> };

function PaletteDemo() {
  const [open, setOpen] = useState(false);
  const items = [
    { id: "home", label: "Home", group: "Screens", onSelect: () => toast("Home") },
    { id: "runs", label: "Runs", group: "Screens", onSelect: () => toast("Runs") },
    {
      id: "j1",
      label: "daily_build",
      meta: "Daily at 06:00",
      group: "Jobs",
      onSelect: () => toast("daily_build"),
    },
    {
      id: "r1",
      label: "#4812 · daily_build",
      meta: "failed · 18 min ago",
      group: "Runs",
      onSelect: () => toast("#4812"),
    },
    {
      id: "m1",
      label: "fct_orders",
      meta: "model",
      group: "Models",
      onSelect: () => toast("fct_orders"),
    },
  ];
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open palette (⌘K)</Button>
      <CommandPalette open={open} onOpenChange={setOpen} items={items} />
      <Toaster />
    </>
  );
}
export const Palette: Story = { render: () => <PaletteDemo /> };

export const Toasts: Story = {
  render: () => (
    <div className="flex gap-2">
      <Button onClick={() => toast.success("Run #4814 succeeded")}>Success</Button>
      <Button onClick={() => toast.error("daily_build #4812 failed · 2 tests")}>Error</Button>
      <Button onClick={() => toast.info("Started daily_build #4814 with overrides")}>Info</Button>
      <Toaster />
    </div>
  ),
};

export const Tooltips: Story = {
  render: () => (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon" aria-label="Notifications">
            🔔
          </Button>
        </TooltipTrigger>
        <TooltipContent>Notifications · 5 unread</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  ),
};
