import { Button, Dialog, DialogContent } from "@starfield/ui";

/**
 * One confirm shape for destructive or fan-out actions on the workspace screens: the title says
 * what will happen and to how many things, the body says what it costs, and nothing runs until
 * the primary is pressed.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  danger,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent
          title={title}
          width={420}
          footer={
            <>
              <Button onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button variant={danger ? "danger" : "primary"} onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </>
          }
        >
          <p className="px-4 py-3 text-sm text-fg-muted">{description}</p>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
