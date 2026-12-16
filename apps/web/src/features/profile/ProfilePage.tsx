import { Button, Card, FactsGrid, Field, PageHeader, SegmentedControl } from "@starfield/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { meQuery, useLogout } from "@/lib/api/queries";
import { type Palette, type Theme, useUiStore } from "@/lib/stores/ui";

const roleLabel: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
  service: "Service",
};

/** Everything that is yours rather than the workspace's: appearance, account, sign out. */
export function ProfilePage({ workspace }: { workspace: string }) {
  const { data: me } = useSuspenseQuery(meQuery());
  const logout = useLogout();
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const palette = useUiStore((s) => s.palette);
  const setPalette = useUiStore((s) => s.setPalette);
  const membership = me.workspaces.find((w) => w.slug === workspace);
  const role = roleLabel[membership?.role ?? "member"] ?? "Member";

  return (
    <>
      <PageHeader
        title="Profile"
        meta={
          <span className="text-fg-subtle">
            {me.user.name} · {me.user.email} · {role} in {membership?.name ?? workspace} ·
            everything that is yours, not the workspace's
          </span>
        }
      />
      <div className="grid items-start gap-5 xl:grid-cols-[1.2fr_1fr]">
        <Card
          title="Appearance"
          meta={<span className="text-xs">remembered in this browser</span>}
          bodyClassName="flex flex-col gap-4 px-4 py-4"
        >
          <Field
            label="Palette"
            layout="row"
            hint="Warm is the default; Platform is the original blue-grey console."
          >
            {() => (
              <SegmentedControl
                aria-label="Palette"
                value={palette}
                onValueChange={(v) => setPalette(v as Palette)}
                options={[
                  { value: "platform", label: "Platform" },
                  { value: "warm", label: "Warm" },
                ]}
              />
            )}
          </Field>
          <Field
            label="Theme"
            layout="row"
            hint="System follows the OS setting and switches with it. The sidebar toggle changes the same setting."
          >
            {() => (
              <SegmentedControl
                aria-label="Theme"
                value={theme}
                onValueChange={(v) => setTheme(v as Theme)}
                options={[
                  { value: "light", label: "Light" },
                  { value: "dark", label: "Dark" },
                  { value: "system", label: "System" },
                ]}
              />
            )}
          </Field>
        </Card>
        <Card
          title="Account"
          bodyClassName="px-4 py-3"
          footer={
            <>
              <span className="flex-1">Signed in through WorkOS on this device.</span>
              <Button size="sm" loading={logout.isPending} onClick={() => logout.mutate()}>
                <LogOut className="size-3.5" aria-hidden /> Sign out
              </Button>
            </>
          }
        >
          <FactsGrid
            labelWidth={120}
            rows={[
              { label: "Name", value: me.user.name },
              { label: "Email", value: me.user.email, mono: true },
              { label: "Workspace role", value: `${role} · ${membership?.name ?? workspace}` },
              {
                label: "Workspaces",
                value: me.workspaces.map((w) => w.name).join(", "),
              },
            ]}
          />
        </Card>
      </div>
    </>
  );
}
