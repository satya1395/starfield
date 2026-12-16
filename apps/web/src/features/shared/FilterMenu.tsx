import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@starfield/ui";
import { ChevronDown } from "lucide-react";

export interface FilterOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

/** "Label  Value ▾" dropdown that sets one URL filter. */
export function FilterMenu<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
  mono,
}: {
  label: string;
  value: T;
  options: FilterOption<T>[];
  onChange: (v: T) => void;
  className?: string;
  mono?: boolean;
}) {
  const current = options.find((o) => o.value === value) ?? options[0];
  const active = options[0] && value !== options[0].value;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex h-7 items-center gap-1.5 rounded-sm border bg-surface px-2.5 text-sm hover:border-border-strong",
            active ? "border-accent text-fg" : "border-border text-fg-muted",
            className,
          )}
        >
          <span>{label}</span>
          <span className={cn("font-medium text-fg", mono && "font-mono text-xs")}>
            {current?.label}
          </span>
          <ChevronDown className="size-3 text-fg-subtle" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[220px]">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
          {options.map((o) => (
            <DropdownMenuRadioItem key={o.value} value={o.value}>
              <span
                className={cn(
                  "flex-1",
                  mono && o.value !== options[0]?.value && "font-mono text-xs",
                )}
              >
                {o.label}
              </span>
              {o.count !== undefined ? (
                <span className="font-mono text-xs text-fg-subtle">{o.count}</span>
              ) : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
