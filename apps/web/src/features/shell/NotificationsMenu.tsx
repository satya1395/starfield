import type { Notification } from "@starfield/contracts";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  type Status,
  StatusDot,
  TopBarBell,
} from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { notificationsQuery, useMarkNotificationsRead } from "@/lib/api/queries";

const severityStatus: Record<Notification["severity"], Status> = {
  error: "err",
  warning: "warn",
  info: "neutral",
};

export function NotificationsMenu({
  workspace,
  onOpen,
  onOpenRules,
}: {
  workspace: string;
  onOpen: (to: string, projectSlug: string) => void;
  onOpenRules: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { data: items = [] } = useQuery(notificationsQuery(workspace));
  const markRead = useMarkNotificationsRead(workspace);
  const unread = items.filter((n) => !n.read).length;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <TopBarBell unread={unread > 0} aria-expanded={open} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[380px] p-0">
        <header className="flex items-center gap-2 border-b border-border-subtle px-3.5 py-2.5">
          <span className="font-medium">Notifications</span>
          <span className="text-xs text-fg-subtle">
            last 7 days{unread ? ` · ${unread} unread` : ""}
          </span>
          <span className="flex-1" />
          <Button
            variant="link"
            size="sm"
            disabled={!unread}
            onClick={() => markRead.mutate("all")}
          >
            Mark all read
          </Button>
        </header>
        <ul className="max-h-[400px] overflow-auto py-1">
          {items.length === 0 ? (
            <li className="px-4 py-8 text-center text-fg-subtle">You are all caught up.</li>
          ) : null}
          {items.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => {
                  if (!n.read) markRead.mutate([n.id]);
                  setOpen(false);
                  onOpen(n.to, n.projectSlug);
                }}
                className="flex w-full items-start gap-2.5 px-3.5 py-2 text-left hover:bg-hover"
              >
                <StatusDot status={severityStatus[n.severity]} className="mt-[5px]" />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className={n.read ? "text-fg-muted" : "font-medium text-fg"}>{n.text}</span>
                  <span className="text-xs text-fg-subtle">
                    {n.rule} · {n.channel} · {n.when}
                  </span>
                </span>
                {!n.read ? (
                  <span aria-label="Unread" className="mt-1.5 size-1.5 rounded-full bg-accent" />
                ) : null}
              </button>
            </li>
          ))}
        </ul>
        <footer className="border-t border-border-subtle px-3.5 py-2">
          <Button
            variant="link"
            size="sm"
            onClick={() => {
              setOpen(false);
              onOpenRules();
            }}
          >
            Alert rules
          </Button>
        </footer>
      </PopoverContent>
    </Popover>
  );
}
