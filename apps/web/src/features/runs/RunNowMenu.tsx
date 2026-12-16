import {
  Button,
  Dialog,
  DialogContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  Field,
  SplitButton,
  Textarea,
} from "@starfield/ui";
import { Play } from "lucide-react";
import { useState } from "react";

/** Primary "Run now" split button with a one-off override dialog (commands, one per line). */
export function RunNowMenu({
  jobName,
  running,
  pending,
  onRun,
  onChooseJob,
}: {
  jobName: string;
  running: boolean;
  pending: boolean;
  onRun: (commands?: string[]) => void;
  /** "Choose another job…": opens the Jobs screen (or a picker) when provided. */
  onChooseJob?: () => void;
}) {
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [text, setText] = useState("");
  const commands = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return (
    <>
      <SplitButton
        variant="primary"
        size="xl"
        loading={pending}
        disabled={running}
        onClick={() => onRun()}
        menuLabel="More run options"
        menu={
          <>
            <DropdownMenuLabel>{jobName}</DropdownMenuLabel>
            <DropdownMenuItem disabled={running} onSelect={() => onRun()}>
              Run now
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={running}
              description="Change the commands for this run only"
              onSelect={() => setOverrideOpen(true)}
            >
              Run with overrides…
            </DropdownMenuItem>
            {onChooseJob ? (
              <DropdownMenuItem description="Pick a different job to run" onSelect={onChooseJob}>
                Choose another job…
              </DropdownMenuItem>
            ) : null}
          </>
        }
      >
        <Play className="size-3.5" aria-hidden /> {running ? "Running…" : "Run now"}
      </SplitButton>
      <Dialog open={overrideOpen} onOpenChange={setOverrideOpen}>
        <DialogContent
          title={`Run ${jobName} with overrides`}
          subtitle="One-off · the job definition is not changed"
          width={560}
          footer={
            <>
              <span className="flex-1 text-sm text-fg-subtle">
                {commands.length} command{commands.length === 1 ? "" : "s"}
              </span>
              <Button onClick={() => setOverrideOpen(false)}>Cancel</Button>
              <Button
                variant="primary"
                disabled={commands.length === 0}
                onClick={() => {
                  setOverrideOpen(false);
                  onRun(commands);
                }}
              >
                Start run
              </Button>
            </>
          }
        >
          <div className="px-5 py-4">
            <Field
              label="Commands"
              hint="One per line, run in order. Selectors like +fct_orders are fine."
            >
              {({ id }) => (
                <Textarea
                  id={id}
                  mono
                  rows={5}
                  value={text}
                  placeholder="dbt build --select +orders"
                  onChange={(e) => setText(e.target.value)}
                  spellCheck={false}
                />
              )}
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
