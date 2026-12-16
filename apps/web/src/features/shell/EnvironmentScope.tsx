import type { EnvironmentSummary } from "@starfield/contracts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EnvironmentPill,
  StatusDot,
} from "@starfield/ui";
import { useState } from "react";
import { DEFAULT_ENV } from "@/lib/search";

/** Environment scope pill in the top bar. Non-production scope renders amber. */
export function EnvironmentScope({
  environments,
  env,
  onChange,
  onManage,
}: {
  environments: EnvironmentSummary[];
  env: string;
  onChange: (env: string) => void;
  onManage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const current = environments.find((e) => e.slug === env);
  if (!current) return null;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <EnvironmentPill
          name={current.name}
          production={current.kind === "production"}
          open={open}
          aria-label={`Environment scope: ${current.name}`}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[340px]">
        <DropdownMenuLabel>
          <span className="flex items-center gap-2">
            <span className="flex-1">Environment</span>
            <span className="font-normal normal-case text-fg-subtle">
              scopes runs, jobs, tests, sources and issues
            </span>
          </span>
        </DropdownMenuLabel>
        {environments.map((e) => (
          <DropdownMenuItem key={e.id} onSelect={() => onChange(e.slug)}>
            <span className="flex items-center gap-2">
              <StatusDot status={e.kind === "production" ? "ok" : "warn"} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">
                  {e.name}
                  {e.slug === env ? (
                    <span className="ml-1.5 text-xs font-normal text-fg-subtle">viewing</span>
                  ) : null}
                </span>
                <span className="truncate font-mono text-xs font-normal text-fg-subtle">
                  {e.connection} · {e.schema}
                </span>
              </span>
              <span className="text-xs text-fg-subtle">{e.lastRunAt ?? "—"}</span>
            </span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onManage} className="text-fg-muted">
          Manage environments
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const isDefaultEnv = (env: string) => env === DEFAULT_ENV;
