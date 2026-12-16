import { cn } from "@starfield/ui";
import { Monitor, Moon, Sun } from "lucide-react";
import { type Theme, useUiStore } from "@/lib/stores/ui";

const options: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

const group =
  "mx-2 flex rounded-sm border border-sidebar-border bg-sidebar-inset p-0.5 text-sidebar-muted";
const cell = "flex h-6 flex-1 items-center justify-center rounded-xs hover:text-sidebar-fg-strong";
const on = "bg-sidebar-active text-sidebar-fg-strong";

/**
 * Sidebar footer: light / dark / system. The palette (Platform or Warm) is a rarer choice and
 * lives on the Profile page.
 */
export function ThemeToggle() {
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  return (
    <div className="mb-1 flex flex-col gap-1">
      <div role="radiogroup" aria-label="Theme" className={group}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={theme === o.value}
            aria-label={o.label}
            title={o.label}
            onClick={() => setTheme(o.value)}
            className={cn(cell, theme === o.value && on)}
          >
            <o.icon className="size-3.5" aria-hidden />
          </button>
        ))}
      </div>
    </div>
  );
}
