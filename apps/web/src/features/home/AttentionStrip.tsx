import type { AttentionItem } from "@starfield/contracts";
import { Button, Card, cn, StatusDot } from "@starfield/ui";
import { useUiStore } from "@/lib/stores/ui";

/**
 * "Needs attention": one card, a count pill, up to three cells divided by hairlines, each with a
 * ringed glyph, a title, a body and two text actions (board). Snoozes are per browser; the list
 * itself comes from the API. When nothing needs a decision the card stays, and says so.
 */
export function AttentionStrip({
  items,
  onOpen,
}: {
  items: AttentionItem[];
  onOpen: (to: string) => void;
}) {
  const snoozed = useUiStore((s) => s.snoozed);
  const snooze = useUiStore((s) => s.snooze);
  const unsnooze = useUiStore((s) => s.unsnooze);
  const now = Date.now();
  const hidden = items.filter((i) => snoozed[i.id] && (snoozed[i.id] ?? 0) > now);
  const visible = items.filter((i) => !hidden.includes(i));
  return (
    <Card
      title="Needs attention"
      meta={
        visible.length ? (
          <span className="rounded-pill bg-err-subtle px-2 text-xs leading-5 font-bold text-err-fg">
            {visible.length}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-pill bg-ok-subtle px-2 text-xs font-semibold text-ok-fg">
            <StatusDot status="ok" /> All clear
          </span>
        )
      }
      actions={
        hidden.length ? (
          <Button
            variant="link"
            size="sm"
            onClick={() => {
              for (const i of hidden) unsnooze(i.id);
            }}
          >
            Show snoozed ({hidden.length})
          </Button>
        ) : null
      }
      bodyClassName="p-0"
    >
      {visible.length === 0 ? (
        <p className="px-4 py-3 text-sm text-fg-muted">
          Nothing needs your attention. Last check just now.
        </p>
      ) : (
        <ul className="grid divide-y divide-border-subtle md:grid-cols-3 md:divide-x md:divide-y-0">
          {visible.map((item) => {
            const err = item.severity === "error";
            return (
              <li key={item.id} className="flex gap-2.5 px-4 py-3">
                <span
                  aria-hidden
                  className={cn(
                    "mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px] text-2xs font-bold",
                    err ? "border-err text-err" : "border-warn-fg text-warn-fg",
                  )}
                >
                  !
                </span>
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="font-semibold">{item.title}</span>
                  <span className="leading-snug text-fg-muted">{item.body}</span>
                  <span className="mt-1 flex items-center gap-3 text-sm">
                    <button
                      type="button"
                      className="font-semibold text-fg hover:underline"
                      onClick={() => onOpen(item.primary.to)}
                    >
                      {item.primary.label}
                    </button>
                    {item.secondary ? (
                      <button
                        type="button"
                        className="text-fg-subtle hover:text-fg hover:underline"
                        onClick={() =>
                          snooze(
                            item.id,
                            item.secondary?.action === "remind" ? 24 * 3600e3 : 3600e3,
                          )
                        }
                      >
                        {item.secondary.label}
                      </button>
                    ) : null}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
