import { Badge, Button, cn, Input, Textarea } from "@starfield/ui";
import { ArrowDown, ArrowUp, GripVertical, X } from "lucide-react";
import { useState } from "react";
import { commandHint } from "./commandLint";

/**
 * One input per dbt step with reorder/remove, lint hints under each row, and a
 * text-mode escape hatch. `original` marks rows that differ (override mode).
 */
export function CommandEditor({
  value,
  onChange,
  original,
  placeholder = "dbt build --select tag:nightly",
}: {
  value: string[];
  onChange: (commands: string[]) => void;
  original?: string[];
  placeholder?: string;
}) {
  const [textMode, setTextMode] = useState(false);
  const update = (i: number, cmd: string) => onChange(value.map((c, j) => (j === i ? cmd : c)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...value];
    const [row] = next.splice(i, 1);
    next.splice(i + d, 0, row ?? "");
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center">
        <span className="text-sm font-medium">Commands</span>
        <span className="flex-1" />
        <Button variant="link" size="sm" onClick={() => setTextMode((m) => !m)}>
          {textMode ? "Edit as list" : "Edit as text"}
        </Button>
      </div>
      {textMode ? (
        <Textarea
          mono
          rows={4}
          value={value.join("\n")}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value.split("\n"))}
          onBlur={() =>
            onChange(value.filter((c) => c.trim()).length ? value.filter((c) => c.trim()) : [""])
          }
        />
      ) : (
        <ol className="flex flex-col gap-1.5">
          {value.map((cmd, i) => {
            const hint = commandHint(cmd, i, value);
            const edited = original ? original[i] !== cmd : false;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and reorderable
              <li key={i} className="flex flex-col gap-1">
                <div
                  className={cn(
                    "flex items-center gap-1.5 rounded-sm border bg-surface pl-1.5",
                    edited ? "border-accent-border bg-accent-subtle/40" : "border-border",
                  )}
                >
                  <GripVertical className="size-3.5 text-fg-subtle" aria-hidden />
                  <span className="w-4 font-mono text-xs text-fg-subtle">{i + 1}</span>
                  <Input
                    mono
                    inputSize="md"
                    aria-label={`Command ${i + 1}`}
                    value={cmd}
                    placeholder={placeholder}
                    onChange={(e) => update(i, e.target.value)}
                    className="border-0 bg-transparent px-1 focus:ring-0"
                  />
                  {edited ? <Badge tone="accent">Edited</Badge> : null}
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Move up"
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp className="size-3.5" aria-hidden />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Move down"
                    disabled={i === value.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown className="size-3.5" aria-hidden />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Remove command"
                    disabled={value.length === 1}
                    onClick={() => onChange(value.filter((_, j) => j !== i))}
                  >
                    <X className="size-3.5" aria-hidden />
                  </Button>
                </div>
                {hint ? (
                  <span
                    className={cn(
                      "pl-9 text-xs",
                      hint.tone === "err"
                        ? "text-err-fg"
                        : hint.tone === "warn"
                          ? "text-warn-fg"
                          : "text-fg-subtle",
                    )}
                  >
                    {hint.text}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {!textMode ? (
        <div>
          <Button variant="link" size="sm" onClick={() => onChange([...value, ""])}>
            + Add command
          </Button>
        </div>
      ) : null}
    </div>
  );
}
