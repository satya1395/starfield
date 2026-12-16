import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Command } from "cmdk";
import { Search } from "lucide-react";
import { useEffect } from "react";
import { cn } from "../lib/cn";
import { Kbd } from "./misc";

export interface CommandItem {
  id: string;
  label: string;
  meta?: string;
  group: string;
  keywords?: string[];
  onSelect: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: CommandItem[];
  placeholder?: string;
  /** Bind ⌘K / Ctrl+K globally while mounted. Escape is handled by the dialog. */
  hotkey?: boolean;
}

/**
 * Substring ranking instead of cmdk's default subsequence fuzzy match, which lets "fct"
 * match "snowflake-prod". Label prefix > label word start > label substring > meta/keywords.
 */
export function rankCommand(value: string, search: string, keywords?: string[]): number {
  const q = search.trim().toLowerCase();
  if (!q) return 1;
  const [label = "", meta = ""] = value.toLowerCase().split("\u0000");
  if (label.startsWith(q)) return 1;
  if (label.split(/[\s_.-]+/).some((w) => w.startsWith(q))) return 0.8;
  if (label.includes(q)) return 0.6;
  if (meta.includes(q) || (keywords ?? []).some((k) => k.toLowerCase().includes(q))) return 0.4;
  return 0;
}

/** ⌘K palette on cmdk. Only K with a modifier is intercepted, so undo/redo pass through. */
export function CommandPalette({
  open,
  onOpenChange,
  items,
  placeholder = "Jump to a screen, run, job, test, source or model…",
  hotkey = true,
}: CommandPaletteProps) {
  useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkey, open, onOpenChange]);

  const groups = Array.from(new Set(items.map((i) => i.group)));

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-scrim" />
        <DialogPrimitive.Content className="fixed top-[120px] left-1/2 z-50 w-[640px] max-w-[calc(100vw-32px)] -translate-x-1/2 overflow-hidden rounded-lg bg-surface shadow-modal focus-visible:outline-none">
          <DialogPrimitive.Title className="sr-only">Command palette</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            {placeholder}
          </DialogPrimitive.Description>
          <Command label="Command palette" filter={rankCommand} className="flex flex-col">
            <div className="flex items-center gap-2.5 border-b border-border-subtle px-3.5 py-3">
              <Search className="size-4 text-fg-subtle" aria-hidden />
              <Command.Input
                autoFocus
                placeholder={placeholder}
                className="min-w-0 flex-1 bg-transparent text-md text-fg outline-none placeholder:text-fg-subtle"
              />
              <Kbd>esc</Kbd>
            </div>
            <Command.List className="max-h-[420px] overflow-auto p-1.5">
              <Command.Empty className="px-4 py-6 text-center text-fg-subtle">
                Nothing matches.
              </Command.Empty>
              {groups.map((group) => (
                <Command.Group
                  key={group}
                  heading={group}
                  className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-fg-subtle [&_[cmdk-group-heading]]:uppercase"
                >
                  {items
                    .filter((i) => i.group === group)
                    .map((i) => (
                      <Command.Item
                        key={i.id}
                        value={`${i.label}\u0000${i.meta ?? ""}`}
                        keywords={i.keywords}
                        onSelect={() => {
                          onOpenChange(false);
                          i.onSelect();
                        }}
                        className={cn(
                          "flex cursor-default items-center gap-2.5 rounded-sm px-2 py-1.5 select-none",
                          "data-[selected=true]:bg-surface-inset",
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate font-mono text-sm font-medium">
                          {i.label}
                        </span>
                        {i.meta ? (
                          <span className="truncate text-xs text-fg-subtle">{i.meta}</span>
                        ) : null}
                      </Command.Item>
                    ))}
                </Command.Group>
              ))}
            </Command.List>
            <div className="flex gap-3.5 border-t border-border-subtle px-3.5 py-2 text-xs text-fg-subtle">
              <span>
                <Kbd>↵</Kbd> open first result
              </span>
              <span>
                <Kbd>⌘K</Kbd> palette
              </span>
              <span>
                <Kbd>⌘P</Kbd> projects
              </span>
            </div>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
